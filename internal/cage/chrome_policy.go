package cage

import _ "embed"

//go:embed chrome-managed-policy.py
var chromeManagedPolicyHelper string

//go:embed chrome-managed-launch.sh
var chromeManagedLaunchHelper string

func chromeManagedPolicyScript() string {
	return "sudo install -d -m 0755 /usr/local/libexec /usr/local/bin /etc/opt/chrome/policies/managed\n" +
		"sudo tee /usr/local/libexec/chrome-managed-policy >/dev/null <<'CHROME_MANAGED_POLICY'\n" + chromeManagedPolicyHelper + "\nCHROME_MANAGED_POLICY\nsudo chmod 0755 /usr/local/libexec/chrome-managed-policy\n" +
		"sudo tee /usr/local/bin/chrome-managed-launch >/dev/null <<'CHROME_MANAGED_LAUNCH'\n" + chromeManagedLaunchHelper + "\nCHROME_MANAGED_LAUNCH\nsudo chmod 0755 /usr/local/bin/chrome-managed-launch\n" +
		"sudo /usr/local/libexec/chrome-managed-policy --apply\n"
}
