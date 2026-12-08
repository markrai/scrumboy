class ScrumboyCli < Formula
  desc "Command-line client for the Scrumboy project board"
  homepage "https://github.com/markrai/scrumboy"
  license "AGPL-3.0-only"
  version "3.47.0"

  on_macos do
    on_arm do
      url "https://github.com/markrai/scrumboy/releases/download/v3.47.0/scrumboy-cli_v3.47.0_darwin_arm64.tar.gz"
      sha256 "73f9605bf45183be49a0b6700ebab6b4efcf79979692e77586667bb0e065345a"
    end
    on_intel do
      url "https://github.com/markrai/scrumboy/releases/download/v3.47.0/scrumboy-cli_v3.47.0_darwin_amd64.tar.gz"
      sha256 "7d0c1eb5e29f1f179c2bb932b6a98f10f40a627fa6b03c2b4c44edb9b2847450"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/markrai/scrumboy/releases/download/v3.47.0/scrumboy-cli_v3.47.0_linux_arm64.tar.gz"
      sha256 "0f33972d518f928bf741b36096988a8d24521b01569931514682ff1b0b9fbda7"
    end
    on_intel do
      url "https://github.com/markrai/scrumboy/releases/download/v3.47.0/scrumboy-cli_v3.47.0_linux_amd64.tar.gz"
      sha256 "3bba9ce61f7f22c90c8c13e0bec75094e9a0001056974d0115c32d32ec8cb63e"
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
