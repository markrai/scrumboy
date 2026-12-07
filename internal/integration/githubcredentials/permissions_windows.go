//go:build windows

package githubcredentials

import (
	"errors"
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

const credentialAllAccess windows.ACCESS_MASK = 0x1F01FF

func credentialSIDs() (*windows.SID, *windows.SID, *windows.SID, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, nil, nil, err
	}
	system, err := windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	if err != nil {
		return nil, nil, nil, err
	}
	admins, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return nil, nil, nil, err
	}
	return user.User.Sid, system, admins, nil
}

func protectCredentialPath(path string, directory bool) error {
	user, _, _, err := credentialSIDs()
	if err != nil {
		return fmt.Errorf("token-user: %w", err)
	}
	flags := ""
	if directory {
		flags = "OICI"
	}
	sd, err := windows.SecurityDescriptorFromString(
		"D:P(A;" + flags + ";FA;;;" + user.String() + ")(A;" + flags + ";FA;;;SY)(A;" + flags + ";FA;;;BA)",
	)
	if err != nil {
		return fmt.Errorf("security-descriptor: %w", err)
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return fmt.Errorf("dacl: %w", err)
	}
	err = windows.SetNamedSecurityInfo(
		path,
		windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		nil,
		nil,
		dacl,
		nil,
	)
	if err != nil {
		return fmt.Errorf("set-named-security-info: %w (winerror=%d)", err, windowsErrorNumber(err))
	}
	return nil
}

func platformErrorDetail(err error) string {
	if n := windowsErrorNumber(err); n != 0 || isWindowsErrno(err) {
		return fmt.Sprintf("%s (winerror=%d)", err.Error(), n)
	}
	return ""
}

func isWindowsErrno(err error) bool {
	var errno windows.Errno
	return errors.As(err, &errno)
}

func windowsErrorNumber(err error) uint32 {
	var errno windows.Errno
	if errors.As(err, &errno) {
		return uint32(errno)
	}
	return 0
}

func validateCredentialPath(path string, _ os.FileInfo, directory bool) error {
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return insecuref("get-named-security-info", err)
	}
	control, _, err := sd.Control()
	if err != nil {
		return insecuref("security-descriptor-control", err)
	}
	if control&windows.SE_DACL_PROTECTED == 0 {
		return insecuref("dacl-not-protected", nil)
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return insecuref("read-dacl", err)
	}
	if dacl == nil {
		return insecuref("null-dacl", nil)
	}
	user, system, admins, err := credentialSIDs()
	if err != nil {
		return insecuref("token-user", err)
	}
	allowed := []*windows.SID{user, system, admins}
	seen := make([]bool, len(allowed))
	for i := uint32(0); i < uint32(dacl.AceCount); i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, i, &ace); err != nil {
			return insecuref("get-ace", err)
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
			return insecuref("unexpected-ace-type", nil)
		}
		if ace.Header.AceFlags&windows.INHERITED_ACE != 0 {
			return insecuref("inherited-ace", nil)
		}
		if ace.Mask != credentialAllAccess {
			return insecuref("ace-mask", nil)
		}
		if !directory && ace.Header.AceFlags != 0 {
			return insecuref("file-ace-inheritance", nil)
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		matched := -1
		for n, candidate := range allowed {
			if sid.Equals(candidate) {
				matched = n
				break
			}
		}
		if matched < 0 || seen[matched] {
			return insecuref("unexpected-or-duplicate-trustee", nil)
		}
		seen[matched] = true
	}
	for _, ok := range seen {
		if !ok {
			return insecuref("missing-required-trustee", nil)
		}
	}
	return nil
}

func syncDirectory(string) error {
	return nil
}
