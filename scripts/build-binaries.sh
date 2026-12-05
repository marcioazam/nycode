#!/usr/bin/env bash
#
# Build Nycode binaries for all platforms locally.
# Mirrors .github/workflows/build-binaries.yml
#
# Usage:
#   ./scripts/build-binaries.sh [--skip-install] [--skip-build] [--offline-model-data] [--platform <platform>] [--out <dir>]
#
# Options:
#   --skip-install       Skip npm ci
#   --skip-build         Skip the package build
#   --offline-model-data Build with bundled model data instead of refreshing it
#   --platform <name>    Build only for specified platform (darwin-arm64, darwin-x64, linux-x64, linux-arm64, windows-x64, windows-arm64)
#   --out <dir>          Output directory (default: packages/coding-agent/binaries)
#
# Output:
#   packages/coding-agent/binaries/
#     nycode-darwin-arm64.tar.gz
#     nycode-darwin-x64.tar.gz
#     nycode-linux-x64.tar.gz
#     nycode-linux-arm64.tar.gz
#     nycode-windows-x64.zip
#     nycode-windows-arm64.zip

set -euo pipefail

cd "$(dirname "$0")/.."
REPO_ROOT="$(pwd)"

SKIP_INSTALL=false
SKIP_BUILD=false
OFFLINE_MODEL_DATA=false
PLATFORM=""
OUTPUT_DIR=""

while [[ $# -gt 0 ]]; do
    case $1 in
        --skip-install)
            SKIP_INSTALL=true
            shift
            ;;
        --skip-build)
            SKIP_BUILD=true
            shift
            ;;
        --offline-model-data)
            OFFLINE_MODEL_DATA=true
            shift
            ;;
        --platform)
            PLATFORM="$2"
            shift 2
            ;;
        --out)
            OUTPUT_DIR="$2"
            shift 2
            ;;
        *)
            echo "Unknown option: $1"
            exit 1
            ;;
    esac
done

# Validate platform if specified
if [[ -n "$PLATFORM" ]]; then
    case "$PLATFORM" in
        darwin-arm64|darwin-x64|linux-x64|linux-arm64|windows-x64|windows-arm64)
            ;;
        *)
            echo "Invalid platform: $PLATFORM"
            echo "Valid platforms: darwin-arm64, darwin-x64, linux-x64, linux-arm64, windows-x64, windows-arm64"
            exit 1
            ;;
    esac
fi

if [[ -z "$OUTPUT_DIR" ]]; then
    OUTPUT_DIR="packages/coding-agent/binaries"
fi
if [[ "$OUTPUT_DIR" != /* ]]; then
    OUTPUT_DIR="$(pwd)/$OUTPUT_DIR"
fi

OUT_MARKER=".nycode-binaries-out"
validate_output_dir() {
    local target="$1"
    if [[ "$target" == "/" ]]; then
        echo "Refusing to use root directory as --out target: $target" >&2
        exit 1
    fi
    if [[ -L "$target" ]]; then
        echo "Refusing to clean symlink --out target: $target" >&2
        exit 1
    fi
    if [[ -e "$target" ]]; then
        if [[ ! -d "$target" ]]; then
            echo "Refusing to overwrite non-directory --out target: $target" >&2
            exit 1
        fi
        if [[ ! -f "$target/$OUT_MARKER" ]] && [[ -n "$(ls -A "$target" 2>/dev/null)" ]]; then
            echo "Refusing to delete non-empty --out directory without $OUT_MARKER marker: $target" >&2
            exit 1
        fi
    fi
}
validate_output_dir "$OUTPUT_DIR"

if [[ "$SKIP_INSTALL" == "false" ]]; then
    echo "==> Installing dependencies..."
    npm ci --ignore-scripts
else
    echo "==> Skipping npm ci (--skip-install)"
fi

if [[ "$SKIP_BUILD" == "false" ]]; then
    if [[ "$OFFLINE_MODEL_DATA" == "true" ]]; then
        echo "==> Building all packages with bundled model data..."
        npm run build:offline
    else
        echo "==> Building all packages..."
        npm run build
    fi
else
    echo "==> Skipping package build (--skip-build)"
fi

echo "==> Building binaries..."
cd packages/coding-agent

# Clean previous builds
validate_output_dir "$OUTPUT_DIR"
rm -rf -- "$OUTPUT_DIR"
mkdir -p "$OUTPUT_DIR"/{darwin-arm64,darwin-x64,linux-x64,linux-arm64,windows-x64,windows-arm64}
touch "$OUTPUT_DIR/$OUT_MARKER"

# Determine which platforms to build
if [[ -n "$PLATFORM" ]]; then
    PLATFORMS=("$PLATFORM")
else
    PLATFORMS=(darwin-arm64 darwin-x64 linux-x64 linux-arm64 windows-x64 windows-arm64)
fi

for platform in "${PLATFORMS[@]}"; do
    echo "Building for $platform..."
    bun_target="bun-$platform"
    if [[ "$platform" == *-x64 ]]; then
        bun_target="${bun_target}-baseline"
    fi

    # Bun compiled executables only embed worker scripts when they are passed as
    # explicit build entrypoints. Bun places them at their path relative to the
    # common directory of all entrypoints, so the main entry must stay in dist/
    # for the worker specifiers in the runtime to resolve.
    #
    # Disable cwd bunfig.toml autoload so project preload scripts cannot crash the
    # standalone binary before Nycode starts (see #7684). Disable cwd .env autoload so
    # project env files do not leak into Nycode's environment (see #10473). Enable
    # package.json autoload so extension dependencies resolve through their
    # package.json main/exports entries instead of only a root index.* (see #12012).
    #
    # --bytecode --format=esm: JSC bytecode is precompiled into the binary, so startup skips parsing
    # the 11 MiB bundle (nycode --version 0.25 s -> 0.05 s, docs/perf/render-leveza-2026-11-24.md). Bytecode needs
    # the Bun that made it; the executable embeds that same Bun (bun docs/bundler/index.mdx, "Bytecode").
    if [[ "$platform" == windows-* ]]; then
        bun build --compile --bytecode --format=esm --no-compile-autoload-bunfig --no-compile-autoload-dotenv --compile-autoload-package-json --external @aws-sdk/client-s3 --target="$bun_target" ./dist/bun/cli.js ./src/image/resize/image-resize-worker.ts ./src/extensions/codemode/worker.ts --outfile "$OUTPUT_DIR/$platform/nycode.exe"
        python3 "$REPO_ROOT/scripts/ci/release/binary_headers.py" verify --platform "$platform" "$OUTPUT_DIR/$platform/nycode.exe"
    else
        bun build --compile --bytecode --format=esm --no-compile-autoload-bunfig --no-compile-autoload-dotenv --compile-autoload-package-json --external @aws-sdk/client-s3 --target="$bun_target" ./dist/bun/cli.js ./src/image/resize/image-resize-worker.ts ./src/extensions/codemode/worker.ts --outfile "$OUTPUT_DIR/$platform/nycode"
        python3 "$REPO_ROOT/scripts/ci/release/binary_headers.py" verify --platform "$platform" "$OUTPUT_DIR/$platform/nycode"
    fi
done

echo "==> Creating release archives..."

# Copy shared files to each platform directory
for platform in "${PLATFORMS[@]}"; do
    cp package.json "$OUTPUT_DIR/$platform/"
    cp README.md "$OUTPUT_DIR/$platform/"
    cp CHANGELOG.md "$OUTPUT_DIR/$platform/"
    cp ../../node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm "$OUTPUT_DIR/$platform/"
    mkdir -p "$OUTPUT_DIR/$platform/theme"
    cp dist/modes/interactive/theme/*.json "$OUTPUT_DIR/$platform/theme/"
    mkdir -p "$OUTPUT_DIR/$platform/assets"
    cp dist/modes/interactive/assets/* "$OUTPUT_DIR/$platform/assets/"
    cp -r dist/core/export-html "$OUTPUT_DIR/$platform/"
    cp -r docs "$OUTPUT_DIR/$platform/"
    cp -r examples "$OUTPUT_DIR/$platform/"
    # nycode: K6 ship the built-in resources next to the binary
    cp -r resources "$OUTPUT_DIR/$platform/"
    # The Antigravity ACP provider spawns its supervisor from <install>/antigravity-acp (getAntigravityAcpAssetsDir);
    # without it every ACP prompt fails at once with "ACP connection closed".
    mkdir -p "$OUTPUT_DIR/$platform/antigravity-acp"
    cp src/extensions/antigravity-acp/assets/* "$OUTPUT_DIR/$platform/antigravity-acp/"
    # Built-in output styles and subagent definitions, where getBuiltinStylesDir and getBuiltinAgentsDir look in a
    # Bun binary (the same copies copy-binary-assets makes in package.json).
    mkdir -p "$OUTPUT_DIR/$platform/builtin-styles" "$OUTPUT_DIR/$platform/builtin-agents"
    cp src/extensions/_shared/builtin-styles/*.md "$OUTPUT_DIR/$platform/builtin-styles/"
    cp src/extensions/subagent/agents/*.md "$OUTPUT_DIR/$platform/builtin-agents/"

    # Copy the selected architecture's native platform helpers next to the executable.
    native_platform="${platform/windows-/win32-}"
    native_path="native/${native_platform%-*}/prebuilds"
    mkdir -p "$OUTPUT_DIR/$platform/$native_path"
    cp -R "../tui/$native_path/$native_platform" "$OUTPUT_DIR/$platform/$native_path/"
done

# Start the host platform's binary once: a named import Bun lacks (e.g. `stripTypeScriptTypes` from `node:module`)
# only fails at load time, after a clean compile and a green Node test suite.
host_os=$(uname -s | tr '[:upper:]' '[:lower:]')
host_arch=$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/')
for platform in "${PLATFORMS[@]}"; do
    if [[ "$platform" == "$host_os-$host_arch" ]]; then
        echo "==> Smoke: $platform/nycode --version"
        "$OUTPUT_DIR/$platform/nycode" --version || { echo "error: the $platform binary does not start" >&2; exit 1; }
    fi
done

# Create archives
cd "$OUTPUT_DIR"

for platform in "${PLATFORMS[@]}"; do
    if [[ "$platform" == windows-* ]]; then
        # Windows (zip)
        echo "Creating nycode-$platform.zip..."
        (cd "$platform" && zip -r "../nycode-$platform.zip" .)
    else
        # Unix platforms (deterministic tar.gz: mtime=0, uid/gid=0, sorted entries)
        echo "Creating nycode-$platform.tar.gz..."
        python3 "$REPO_ROOT/scripts/ci/release/binary_headers.py" tar --source "$platform" --output "nycode-$platform.tar.gz" --prefix nycode
    fi
done

# Extract archives for easy local testing
echo "==> Extracting archives for testing..."
for platform in "${PLATFORMS[@]}"; do
    rm -rf "$platform"
    if [[ "$platform" == windows-* ]]; then
        mkdir -p "$platform" && (cd "$platform" && unzip -q "../nycode-$platform.zip")
    else
        tar -xzf "nycode-$platform.tar.gz" && mv nycode "$platform"
    fi
done

echo ""
echo "==> Build complete!"
echo "Archives available in $OUTPUT_DIR/"
ls -lh -- *.tar.gz *.zip 2>/dev/null || true
echo ""
echo "Extracted directories for testing:"
for platform in "${PLATFORMS[@]}"; do
    if [[ "$platform" == windows-* ]]; then
        echo "  $OUTPUT_DIR/$platform/nycode.exe"
    else
        echo "  $OUTPUT_DIR/$platform/nycode"
    fi
done
