//go:build !windows

package githubcredentials

import "os"

func publishCredentialDir(stage, dest string) error {
	return os.Rename(stage, dest)
}
