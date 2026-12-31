cask "claude-cage" do
  arch arm: "arm64", intel: "amd64"

  version "0.2.9"
  sha256 arm:   "e6ff315fc47f0001fbc2b2a61ac96e833f4cd2573d002fec4c4127801a9a8507",
         intel: "5ab2b58efc28a18ea68de9b418b1055e4aeddbca531b0199231d4fd42a765876"

  url "https://github.com/Lee-xeo/Claude-Cage/releases/download/v#{version}/Cage-#{version}-macos-#{arch}.dmg",
      verified: "github.com/Lee-xeo/Claude-Cage/"
  name "Cage"
  desc "Isolated local Linux workspace for Claude Code and Claude Desktop"
  homepage "https://claude-cage.com/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on macos: ">= :sonoma"

  app "Cage.app"
  binary "#{appdir}/Cage.app/Contents/Resources/cage"

  # Upgrades and uninstalls keep ~/.claude-cage (virtual machine disks,
  # configuration, and project data) intact.
  uninstall quit: "io.github.lee-xeo.claude-cage"

  zap trash: [
    "~/Library/Caches/io.github.lee-xeo.claude-cage",
    "~/Library/Preferences/io.github.lee-xeo.claude-cage.plist",
    "~/Library/Saved Application State/io.github.lee-xeo.claude-cage.savedState",
  ]
end
