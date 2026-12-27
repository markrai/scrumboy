package config

import (
	"encoding/json"
	"go/ast"
	"go/constant"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
)

// Application-owned runtime settings are classified in InstanceInventory.
// An exception must name the variable and explain why its value is outside the
// inspector contract. CLI, test, and dependency/OS reads are outside this check.
var instanceEnvExclusions = map[string]string{}

type serverSourcePackage struct {
	ImportPath string
	Dir        string
	Export     string
	GoFiles    []string
	Module     *struct{ Main bool }
}

func TestInstanceInventoryCoversServerEnvironment(t *testing.T) {
	// Use the same toolchain as this test, including when go selected a cached toolchain.
	goBin := filepath.Join(runtime.GOROOT(), "bin", "go")
	if runtime.GOOS == "windows" {
		goBin += ".exe"
	}
	cmd := exec.CommandContext(t.Context(), goBin, "list", "-mod=readonly", "-deps", "-export", "-json", "./cmd/scrumboy")
	cmd.Dir = filepath.Join("..", "..")
	output, err := cmd.Output()
	if err != nil {
		if exit, ok := err.(*exec.ExitError); ok {
			t.Fatalf("list server sources: %v\n%s", err, exit.Stderr)
		}
		t.Fatal(err)
	}
	exports := make(map[string]string)
	fset := token.NewFileSet()
	var configFiles []*ast.File
	exclusionsUsed := make(map[string]bool)
	decoder := json.NewDecoder(strings.NewReader(string(output)))
	for decoder.More() {
		var pkg serverSourcePackage
		if err := decoder.Decode(&pkg); err != nil {
			t.Fatal(err)
		}
		exports[pkg.ImportPath] = pkg.Export
		if pkg.Module == nil || !pkg.Module.Main {
			continue
		}
		entries, err := os.ReadDir(pkg.Dir)
		if err != nil {
			t.Fatal(err)
		}
		// Also inspect alternate platform files for direct reads in packages
		// that are part of the production server graph on this platform.
		for _, entry := range entries {
			name := entry.Name()
			if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
				continue
			}
			file, err := parser.ParseFile(fset, filepath.Join(pkg.Dir, name), nil, 0)
			if err != nil {
				t.Fatal(err)
			}
			checkDirectEnvironmentReaders(t, fset, pkg.ImportPath, file, exclusionsUsed)
			if pkg.ImportPath == "scrumboy/internal/config" && file.Name.Name == "config" {
				for _, active := range pkg.GoFiles {
					if active == name {
						configFiles = append(configFiles, file)
					}
				}
			}
		}
	}

	t.Setenv("SQLITE_PATH", "")
	t.Setenv("DATA_DIR", t.TempDir())
	classified := make(map[string]bool)
	for _, row := range FromEnv().InstanceInventory() {
		switch row.Sensitivity {
		case "secret", "restricted", "value":
			classified[row.Key] = true
		default:
			t.Errorf("%s has no supported sensitivity classification", row.Key)
		}
	}
	for key, pos := range configEnvironmentReads(t, fset, configFiles, exports) {
		if classified[key] {
			continue
		}
		if strings.TrimSpace(instanceEnvExclusions[key]) != "" {
			exclusionsUsed[key] = true
			continue
		}
		t.Errorf("%s: %s is read by the server but has no inventory classification or documented exclusion", pos, key)
	}
	for key := range instanceEnvExclusions {
		if !exclusionsUsed[key] {
			t.Errorf("%s has an unused environment exclusion", key)
		}
	}
}

func checkDirectEnvironmentReaders(t *testing.T, fset *token.FileSet, pkg string, file *ast.File, exclusionsUsed map[string]bool) {
	t.Helper()
	envImports := make(map[string]string)
	for _, spec := range file.Imports {
		path, _ := strconv.Unquote(spec.Path.Value)
		switch path {
		case "os", "syscall", "golang.org/x/sys/unix", "golang.org/x/sys/windows":
			name := filepath.Base(path)
			if spec.Name != nil {
				name = spec.Name.Name
			}
			if name == "." {
				t.Errorf("%s: use a named import so environment reads can be classified", fset.Position(spec.Pos()))
			}
			envImports[name] = path
		}
	}
	allowed := make(map[*ast.SelectorExpr]bool)
	ast.Inspect(file, func(node ast.Node) bool {
		call, ok := node.(*ast.CallExpr)
		if !ok || len(call.Args) == 0 {
			return true
		}
		ref, ok := ast.Unparen(call.Fun).(*ast.SelectorExpr)
		if !ok || !isEnvironmentReader(ref, envImports) {
			return true
		}
		if lit, ok := ast.Unparen(call.Args[0]).(*ast.BasicLit); ok && lit.Kind == token.STRING {
			key, _ := strconv.Unquote(lit.Value)
			if strings.TrimSpace(instanceEnvExclusions[key]) != "" {
				allowed[ref], exclusionsUsed[key] = true, true
			}
		}
		return true
	})
	if pkg == "scrumboy/internal/config" && filepath.Base(fset.Position(file.Pos()).Filename) == "inventory_env.go" {
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Name.Name != "lookup" || fn.Recv == nil || fn.Body == nil {
				continue
			}
			ast.Inspect(fn.Body, func(node ast.Node) bool {
				if call, ok := node.(*ast.CallExpr); ok && len(call.Args) == 1 {
					if ref, ok := ast.Unparen(call.Fun).(*ast.SelectorExpr); ok && ref.Sel.Name == "LookupEnv" {
						if key, ok := ast.Unparen(call.Args[0]).(*ast.Ident); ok && key.Name == "key" {
							allowed[ref] = true
						}
					}
				}
				return true
			})
		}
	}
	ast.Inspect(file, func(node ast.Node) bool {
		if ref, ok := node.(*ast.SelectorExpr); ok && isEnvironmentReader(ref, envImports) && !allowed[ref] {
			t.Errorf("%s: route %s through the inventory environment reader or document a named exclusion", fset.Position(ref.Pos()), ref.Sel.Name)
		}
		return true
	})
}

func isEnvironmentReader(ref *ast.SelectorExpr, imports map[string]string) bool {
	pkg, ok := ref.X.(*ast.Ident)
	if !ok || pkg.Obj != nil || imports[pkg.Name] == "" {
		return false
	}
	switch ref.Sel.Name {
	case "Getenv", "LookupEnv", "Environ", "ExpandEnv", "GetEnvironmentVariable", "GetEnvironmentStrings":
		return true
	}
	return false
}

func configEnvironmentReads(t *testing.T, fset *token.FileSet, files []*ast.File, exports map[string]string) map[string]token.Position {
	t.Helper()
	info := types.Info{Defs: map[*ast.Ident]types.Object{}, Uses: map[*ast.Ident]types.Object{},
		Types: map[ast.Expr]types.TypeAndValue{}, Selections: map[*ast.SelectorExpr]*types.Selection{}}
	conf := types.Config{Importer: importer.ForCompiler(fset, "gc", func(path string) (io.ReadCloser, error) {
		return os.Open(exports[path])
	})}
	pkg, err := conf.Check("scrumboy/internal/config", fset, files, &info)
	if err != nil {
		t.Fatalf("type-check configuration source: %v", err)
	}
	reader := pkg.Scope().Lookup("envReader")
	if reader == nil {
		t.Fatal("cannot locate the server environment reader")
	}
	lookup, _, _ := types.LookupFieldOrMethod(types.NewPointer(reader.Type()), false, pkg, "lookup")
	entry, ok := lookup.(*types.Func)
	if !ok {
		t.Fatal("cannot locate the server environment lookup method")
	}
	readParams := map[*types.Func]map[int]bool{entry: {0: true}}

	type envCall struct {
		caller, target *types.Func
		args           []ast.Expr
	}
	var calls []envCall
	direct := make(map[*ast.Ident]bool)
	mutable := make(map[types.Object]bool)
	markMutable := func(expr ast.Expr) {
		if name, ok := expr.(*ast.Ident); ok {
			mutable[info.Uses[name]] = true
		}
	}
	for _, file := range files {
		for _, decl := range file.Decls {
			// Scan package initializers as well as function bodies.
			var caller *types.Func
			if fn, ok := decl.(*ast.FuncDecl); ok {
				caller, _ = info.Defs[fn.Name].(*types.Func)
			}
			ast.Inspect(decl, func(node ast.Node) bool {
				switch write := node.(type) {
				case *ast.AssignStmt:
					for _, lhs := range write.Lhs {
						markMutable(lhs)
					}
				case *ast.RangeStmt:
					markMutable(write.Key)
					markMutable(write.Value)
				case *ast.UnaryExpr:
					if write.Op == token.AND {
						markMutable(write.X)
					}
				}
				call, ok := node.(*ast.CallExpr)
				if !ok {
					return true
				}
				var name *ast.Ident
				args := call.Args
				switch ref := ast.Unparen(call.Fun).(type) {
				case *ast.Ident:
					name = ref
				case *ast.SelectorExpr:
					name = ref.Sel
					if sel := info.Selections[ref]; sel != nil && sel.Kind() == types.MethodExpr && len(args) > 0 {
						args = args[1:]
					}
				}
				if target, ok := info.Uses[name].(*types.Func); ok && target.Pkg() == pkg {
					calls = append(calls, envCall{caller: caller, target: target, args: args})
					direct[name] = true
				}
				return true
			})
		}
	}

	callerParam := func(call envCall, arg ast.Expr) int {
		name, ok := ast.Unparen(arg).(*ast.Ident)
		if !ok || call.caller == nil || mutable[info.Uses[name]] {
			return -1
		}
		params := call.caller.Signature().Params()
		for i := range params.Len() {
			if info.Uses[name] == params.At(i) {
				return i
			}
		}
		return -1
	}
	// Trace a key passed unchanged through helpers back to its call sites.
	for changed := true; changed; {
		changed = false
		for _, call := range calls {
			for index := range readParams[call.target] {
				if index >= len(call.args) {
					continue
				}
				pos := callerParam(call, call.args[index])
				if pos >= 0 && !readParams[call.caller][pos] {
					if readParams[call.caller] == nil {
						readParams[call.caller] = make(map[int]bool)
					}
					readParams[call.caller][pos] = true
					changed = true
				}
			}
		}
	}

	keys := make(map[string]token.Position)
	for _, call := range calls {
		for index := range readParams[call.target] {
			if index >= len(call.args) {
				continue
			}
			arg := call.args[index]
			value := info.Types[arg].Value
			switch {
			case value != nil && value.Kind() == constant.String:
				keys[constant.StringVal(value)] = fset.Position(arg.Pos())
			case callerParam(call, arg) >= 0:
			default:
				t.Errorf("%s: environment key must be a constant or forwarded parameter", fset.Position(arg.Pos()))
			}
		}
	}
	for ident, obj := range info.Uses {
		if fn, ok := obj.(*types.Func); ok && len(readParams[fn]) > 0 && !direct[ident] {
			t.Errorf("%s: call environment readers directly so their keys can be classified", fset.Position(ident.Pos()))
		}
	}
	return keys
}
