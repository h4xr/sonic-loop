#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const pkg = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")
);
const version = pkg.version;
const releaseDir = path.join(repoRoot, "release");

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, {
    stdio: "inherit",
    cwd: repoRoot,
    env: {
      ...process.env,
      COPYFILE_DISABLE: "1",
    },
    ...opts,
  });
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function stripJunkFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name === ".DS_Store" || entry.name.startsWith("._")) {
      fs.rmSync(full, { recursive: true, force: true });
      continue;
    }
    if (entry.isDirectory()) {
      stripJunkFiles(full);
    }
  }
}

console.log(`→ Building Sonic Loop v${version} TypeScript dist...`);
fs.rmSync(path.join(repoRoot, "dist"), { recursive: true, force: true });
fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });

run("npm", ["run", "build"]);

console.log(`→ Packing npm tarball (sonic-loop-${version}.tgz)...`);
run("npm", ["pack", "--pack-destination", releaseDir]);
const npmTarballName = `sonic-loop-${version}.tgz`;
const npmTarballPath = path.join(releaseDir, npmTarballName);

console.log(`→ Assembling standalone zero-install bundle (sonic-loop-v${version})...`);
const stageParent = fs.mkdtempSync(path.join(os.tmpdir(), "sonic-loop-release-"));
const bundleFolderName = `sonic-loop-v${version}`;
const stageDir = path.join(stageParent, bundleFolderName);
fs.mkdirSync(stageDir, { recursive: true });

try {
  // Copy compiled runtime, bins, docs, and bundled PulseTrace demo app
  fs.cpSync(path.join(repoRoot, "dist"), path.join(stageDir, "dist"), {
    recursive: true,
  });
  fs.cpSync(path.join(repoRoot, "bin"), path.join(stageDir, "bin"), {
    recursive: true,
  });
  fs.cpSync(
    path.join(repoRoot, "examples", "pulsetrace"),
    path.join(stageDir, "examples", "pulsetrace"),
    { recursive: true }
  );
  fs.mkdirSync(path.join(stageDir, "docs", "demo"), { recursive: true });
  fs.copyFileSync(
    path.join(repoRoot, "docs", "demo", "storyboard.json"),
    path.join(stageDir, "docs", "demo", "storyboard.json")
  );
  if (fs.existsSync(path.join(repoRoot, "docs", "assets"))) {
    fs.cpSync(
      path.join(repoRoot, "docs", "assets"),
      path.join(stageDir, "docs", "assets"),
      { recursive: true }
    );
  }

  for (const f of ["package.json", "package-lock.json", "README.md", "LICENSE"]) {
    fs.copyFileSync(path.join(repoRoot, f), path.join(stageDir, f));
  }

  // Install pure-JS production runtime dependencies cleanly
  run(
    "npm",
    ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
    { cwd: stageDir }
  );
  fs.rmSync(path.join(stageDir, "package-lock.json"), { force: true });

  // Top-level ready-to-run executables (`./sonic-loop` and `./sonic-loop-mcp`)
  const cliLauncher = path.join(stageDir, "sonic-loop");
  fs.writeFileSync(
    cliLauncher,
    `#!/usr/bin/env node\nimport "./dist/cli.js";\n`,
    { mode: 0o755 }
  );

  const mcpLauncher = path.join(stageDir, "sonic-loop-mcp");
  fs.writeFileSync(
    mcpLauncher,
    `#!/usr/bin/env node\nimport "./dist/mcp.js";\n`,
    { mode: 0o755 }
  );

  // Optional PATH installer script (`./install.sh`)
  const installScript = path.join(stageDir, "install.sh");
  fs.writeFileSync(
    installScript,
    `#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
TARGET_BIN="\${SONIC_LOOP_BIN_DIR:-}"

if [[ -z "\$TARGET_BIN" ]]; then
  if [[ -w "/usr/local/bin" ]]; then
    TARGET_BIN="/usr/local/bin"
  else
    TARGET_BIN="\$HOME/.local/bin"
    mkdir -p "\$TARGET_BIN"
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 20) is required. Install from https://nodejs.org/" >&2
  exit 1
fi

ln -sf "\$SCRIPT_DIR/sonic-loop" "\$TARGET_BIN/sonic-loop"
ln -sf "\$SCRIPT_DIR/sonic-loop-mcp" "\$TARGET_BIN/sonic-loop-mcp"

echo "Installed Sonic Loop v${version}:"
echo "  sonic-loop     -> \$TARGET_BIN/sonic-loop"
echo "  sonic-loop-mcp -> \$TARGET_BIN/sonic-loop-mcp"

if [[ ":\$PATH:" != *":\$TARGET_BIN:"* ]]; then
  echo ""
  echo "Note: Add \$TARGET_BIN to your PATH if needed:"
  echo "  export PATH=\\"\$TARGET_BIN:\\$PATH\\""
fi
`,
    { mode: 0o755 }
  );

  fs.chmodSync(path.join(stageDir, "bin", "sonic-loop.js"), 0o755);
  fs.chmodSync(path.join(stageDir, "bin", "sonic-loop-mcp.js"), 0o755);

  stripJunkFiles(stageDir);

  const tarName = `sonic-loop-v${version}-standalone.tar.gz`;
  const tarPath = path.join(releaseDir, tarName);
  console.log(`→ Creating ${tarName}...`);
  run("tar", ["--no-xattrs", "-czf", tarPath, bundleFolderName], {
    cwd: stageParent,
  });

  const zipName = `sonic-loop-v${version}-standalone.zip`;
  const zipPath = path.join(releaseDir, zipName);
  console.log(`→ Creating ${zipName}...`);
  run("zip", ["-r", "-q", "-X", zipPath, bundleFolderName], {
    cwd: stageParent,
  });

  const artifacts = [tarName, zipName, npmTarballName];
  const sumsLines = artifacts.map((name) => {
    const digest = sha256File(path.join(releaseDir, name));
    return `${digest}  ${name}`;
  });
  const sumsPath = path.join(releaseDir, "SHA256SUMS.txt");
  fs.writeFileSync(sumsPath, `${sumsLines.join("\n")}\n`, "utf8");

  console.log(`\nRelease artifacts ready in ${releaseDir}:`);
  for (const line of sumsLines) {
    console.log(`  ${line}`);
  }
} finally {
  fs.rmSync(stageParent, { recursive: true, force: true });
}
