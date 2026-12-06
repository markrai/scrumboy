//go:build windows

package githubcredentials

import (
	"errors"
	"os"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

// publishCredentialDir atomically publishes the staged credential directory.
// Windows can return ERROR_ACCESS_DENIED (5) or ERROR_SHARING_VIOLATION (32)
// while Defender, Search, or another scanner still holds the newly written
// bundle. Retry only those two errors, matching cmd/scrumboy-cli replaceFile.
func publishCredentialDir(stage, dest string) error {
	deadline := time.Now().Add(2 * time.Second)
	for {
		err := os.Rename(stage, dest)
		if err == nil || !renameRetryable(err) || time.Now().After(deadline) {
			return err
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func renameRetryable(err error) bool {
	var pe *os.PathError
	if errors.As(err, &pe) && pe.Err != nil {
		err = pe.Err
	}
	var werr windows.Errno
	if errors.As(err, &werr) {
		return werr == windows.ERROR_ACCESS_DENIED || werr == windows.ERROR_SHARING_VIOLATION
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		converted := windows.Errno(errno)
		return converted == windows.ERROR_ACCESS_DENIED || converted == windows.ERROR_SHARING_VIOLATION
	}
	return false
}
