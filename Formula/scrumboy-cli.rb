class ScrumboyCli < Formula
  desc "Command-line client for the Scrumboy project board"
  homepage "https://github.com/markrai/scrumboy"
  license "AGPL-3.0-only"
  version "3.46.1"

  on_macos do
    on_arm do
      url "https://github.com/markrai/scrumboy/releases/download/v3.46.1/scrumboy-cli_v3.46.1_darwin_arm64.tar.gz"
      sha256 "f8f607467c2ae639b7b20e6c08569139486a06e3b3b0ff6a6b1a3c3e4dbef4c5"
    end
    on_intel do
      url "https://github.com/markrai/scrumboy/releases/download/v3.46.1/scrumboy-cli_v3.46.1_darwin_amd64.tar.gz"
      sha256 "f8aa16344a7e606e9443ae5560dde4fa2b9e4b7cf73c33df3b0b117ad0d60e02"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/markrai/scrumboy/releases/download/v3.46.1/scrumboy-cli_v3.46.1_linux_arm64.tar.gz"
      sha256 "b972d110e5d953f2f0df63643e708728ccdd12c2e1d5829ae55a26fcf947c21d"
    end
    on_intel do
      url "https://github.com/markrai/scrumboy/releases/download/v3.46.1/scrumboy-cli_v3.46.1_linux_amd64.tar.gz"
      sha256 "25be28df5c8f9d9b054d0f3e107025b44ae7c28c6b86e128cd7803b16c0a76ed"
    end
  end

  head do
    url "https://github.com/markrai/scrumboy.git", branch: "main"
    depends_on "go" => :build
  end

  def install
    if build.head?
      system "go", "build", *std_go_args(ldflags: "-s -w -X main.version=HEAD"), "./cmd/scrumboy-cli"
    else
      bin.install "scrumboy-cli"
    end
  end

  test do
    assert_match "scrumboy-cli", shell_output("#{bin}/scrumboy-cli version")
  end
end
