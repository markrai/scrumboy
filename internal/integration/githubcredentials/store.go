package githubcredentials

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"syscall"

	"scrumboy/internal/integration/githubmanifest"
)

var ErrAlreadyConfigured = errors.New("GitHub App credentials already exist")
var ErrInvalidCredentials = errors.New("GitHub App credentials are invalid")
var ErrInsecureStorage = errors.New("GitHub App credential storage is not private")

const directoryName = ".scrumboy-github-app"
const credentialsFileName = "credentials.json"
const maxCredentialsBytes = 96 * 1024

type Bundle struct {
	Version       int    `json:"version"`
	AppID         int64  `json:"appId"`
	Slug          string `json:"slug"`
	PrivateKey    string `json:"privateKey"`
	WebhookSecret string `json:"webhookSecret"`
}

type Store struct {
	dataDir string
	mu      sync.Mutex
}

func New(dataDir string) (*Store, error) {
	if dataDir == "" {
		return nil, insecuref("data-dir-empty", nil)
	}
	info, err := os.Stat(dataDir)
	if err != nil {
		return nil, insecuref("stat-data-dir", err)
	}
	if !info.IsDir() {
		return nil, insecuref("data-dir-not-directory", nil)
	}
	return &Store{dataDir: dataDir}, nil
}

func (s *Store) directory() string {
	return filepath.Join(s.dataDir, directoryName)
}

func (s *Store) Load() (githubmanifest.Credentials, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	root := s.directory()
	info, err := os.Lstat(root)
	if errors.Is(err, os.ErrNotExist) {
		return githubmanifest.Credentials{}, false, nil
	}
	if err != nil {
		return githubmanifest.Credentials{}, false, insecuref("lstat-credential-dir", err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return githubmanifest.Credentials{}, false, insecuref("credential-dir-not-directory", nil)
	}
	if err := validateCredentialPath(root, info, true); err != nil {
		return githubmanifest.Credentials{}, false, err
	}
	name := filepath.Join(root, credentialsFileName)
	fileInfo, err := os.Lstat(name)
	if err != nil {
		return githubmanifest.Credentials{}, false, insecuref("lstat-credential-file", err)
	}
	if !fileInfo.Mode().IsRegular() || fileInfo.Size() > maxCredentialsBytes {
		return githubmanifest.Credentials{}, false, insecuref("credential-file-not-regular", nil)
	}
	if err := validateCredentialPath(name, fileInfo, false); err != nil {
		return githubmanifest.Credentials{}, false, err
	}
	f, err := os.Open(name)
	if err != nil {
		return githubmanifest.Credentials{}, false, insecuref("open-credential-file", err)
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxCredentialsBytes+1))
	if err != nil || len(data) > maxCredentialsBytes {
		return githubmanifest.Credentials{}, false, ErrInvalidCredentials
	}
	var bundle Bundle
	if err := json.Unmarshal(data, &bundle); err != nil || bundle.Version != 1 ||
		bundle.AppID <= 0 || bundle.Slug == "" || len(bundle.PrivateKey) == 0 ||
		len(bundle.PrivateKey) > 64*1024 || len(bundle.WebhookSecret) < 32 ||
		len(bundle.WebhookSecret) > 4096 {
		return githubmanifest.Credentials{}, false, ErrInvalidCredentials
	}
	return githubmanifest.Credentials{
		AppID:         bundle.AppID,
		Slug:          bundle.Slug,
		PrivateKey:    []byte(bundle.PrivateKey),
		WebhookSecret: bundle.WebhookSecret,
	}, true, nil
}

func (s *Store) Save(c githubmanifest.Credentials) error {
	if c.AppID <= 0 || c.Slug == "" || len(c.PrivateKey) == 0 || len(c.PrivateKey) > 64*1024 ||
		len(c.WebhookSecret) < 32 || len(c.WebhookSecret) > 4096 {
		return ErrInvalidCredentials
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dest := s.directory()
	_, err := os.Lstat(dest)
	if err == nil {
		return ErrAlreadyConfigured
	}
	if !errors.Is(err, os.ErrNotExist) {
		return insecuref("lstat-credential-dir", err)
	}
	stage, err := os.MkdirTemp(s.dataDir, ".scrumboy-github-staging-*")
	if err != nil {
		return insecuref("mkdir-staging", err)
	}
	defer os.RemoveAll(stage)
	if err := protectCredentialPath(stage, true); err != nil {
		return insecuref("protect-staging-dir", err)
	}
	bundle := Bundle{Version: 1, AppID: c.AppID, Slug: c.Slug, PrivateKey: string(c.PrivateKey), WebhookSecret: c.WebhookSecret}
	data, err := json.Marshal(bundle)
	if err != nil || len(data) > maxCredentialsBytes {
		return ErrInvalidCredentials
	}
	file, err := os.OpenFile(filepath.Join(stage, credentialsFileName), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return insecuref("create-credential-file", err)
	}
	if err := protectCredentialPath(file.Name(), false); err != nil {
		file.Close()
		return insecuref("protect-credential-file", err)
	}
	if _, err := file.Write(data); err != nil {
		file.Close()
		return insecuref("write-credential-file", err)
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return insecuref("sync-credential-file", err)
	}
	if err := file.Close(); err != nil {
		return insecuref("close-credential-file", err)
	}
	if err := syncDirectory(stage); err != nil {
		return insecuref("sync-staging-dir", err)
	}
	if _, err := os.Lstat(dest); err == nil {
		return ErrAlreadyConfigured
	} else if !errors.Is(err, os.ErrNotExist) {
		return insecuref("lstat-credential-dir-before-rename", err)
	}
	if err := publishCredentialDir(stage, dest); err != nil {
		return insecuref("rename-staging-dir", err)
	}
	if err := syncDirectory(s.dataDir); err != nil {
		return insecuref("sync-data-dir", err)
	}
	return nil
}

func insecuref(op string, err error) error {
	if err == nil {
		return fmt.Errorf("%w (%s)", ErrInsecureStorage, op)
	}
	return fmt.Errorf("%w (%s: %s)", ErrInsecureStorage, op, insecureDetail(err))
}

func insecureDetail(err error) string {
	var pe *os.PathError
	if errors.As(err, &pe) && pe.Err != nil {
		return fmt.Sprintf("%s | %s", err.Error(), insecureDetail(pe.Err))
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		return fmt.Sprintf("%s (errno=%d)", err.Error(), int(errno))
	}
	if detail := platformErrorDetail(err); detail != "" {
		return detail
	}
	return err.Error()
}
