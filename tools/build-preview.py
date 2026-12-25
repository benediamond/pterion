#!/usr/bin/env python3
"""Package the current static app as one HTML file, without a server or JS build tools.

    python3 tools/build-preview.py --output /tmp/pterion-preview.html

The preview uses local leaderboards and disables accounts and telemetry. Missing atlas
assets are an error unless --allow-remote is supplied for an online preview; that option
loads only missing read-only assets from a pinned upstream revision.
"""
import argparse
import base64
import json
import mimetypes
import posixpath
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UPSTREAM = "https://raw.githubusercontent.com/DiamondJM/pterion/31f6933925fbc87a0b87c47bbad884e4f4dd1a4e/"
REQUIRED = ["data/atlas.bin", "data/splash.jpg", "data/turn.jpg", *(
    f"data/compete/{name}-opening.bin" for name in ("pterional", "orbitozygomatic", "far-lateral"))]


def js_json(value):
    return json.dumps(value, ensure_ascii=True, separators=(",", ":")).replace("<", "\\u003c")


def module_name(owner, specifier):
    if specifier == "three":
        path = "vendor/three.module.min.js"
    elif specifier.startswith("three/addons/"):
        path = "vendor/addons/" + specifier.removeprefix("three/addons/")
    elif specifier.startswith("."):
        path = posixpath.normpath(posixpath.join(posixpath.dirname(owner), specifier))
    else:
        raise ValueError(f"Unsupported import in {owner}: {specifier}")
    if not (ROOT / path).is_file():
        raise ValueError(f"Missing imported module: {path}")
    return "@pterion/" + path


def module_source(path):
    if path == "src/config.js":
        return "export const SCORES = '', CLERK = '', CLERK_TEST = '';"
    source = (ROOT / path).read_text()
    # Static imports here include Three's multiline named-import declarations.
    source = re.sub(r"(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(['\"])([^'\"]+)\2",
                    lambda m: m[1] + m[2] + module_name(path, m[3]) + m[2], source)
    return source


BOOT = r"""
(() => {
  const bundle = JSON.parse(document.getElementById('pterion-bundle').textContent);
  const nativeFetch = window.fetch.bind(window);
  const base = new URL('.', location.href);
  const blobs = new Map();
  function asset(path) {
    if (!blobs.has(path)) {
      const entry = bundle.assets[path];
      if (!entry) return null;
      const raw = atob(entry.data), bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      blobs.set(path, new Blob([bytes], { type: entry.type }));
      delete entry.data;
    }
    return blobs.get(path);
  }
  const assetURLs = new Map();
  function imageURL(path) {
    if (!assetURLs.has(path)) {
      const blob = asset(path);
      assetURLs.set(path, blob ? URL.createObjectURL(blob) : bundle.remote[path]);
    }
    return assetURLs.get(path);
  }
  window.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
    const method = (options.method || input.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') throw new Error('This preview does not send data to external services.');
    if (url.href.split(/[?#]/)[0] === location.href.split(/[?#]/)[0]) return new Response(null, { status: 200 });
    const path = url.href.startsWith(base.href) ? decodeURIComponent(url.pathname.slice(base.pathname.length)) : null;
    const blob = path && asset(path);
    if (blob) return new Response(method === 'HEAD' ? null : blob, {
      headers: { 'Content-Type': blob.type, 'Content-Length': String(blob.size) },
    });
    if (path && bundle.remote[path]) return nativeFetch(bundle.remote[path], { ...options, method, credentials: 'omit' });
    if (url.protocol === 'blob:' || url.protocol === 'data:') return nativeFetch(input, options);
    throw new Error('Asset is not included in this preview: ' + (path || url.href));
  };
  for (const image of document.querySelectorAll('[data-preview-src]')) image.src = imageURL(image.dataset.previewSrc);
  const imports = {};
  const moduleURL = source => URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  // Workers do not inherit the document's import map. Give this pure-module dependency
  // its own blob URL, then embed the worker URL in the module that starts it.
  const treeName = '@pterion/src/vesseltree.js';
  imports[treeName] = moduleURL(bundle.modules['src/vesseltree.js']);
  const workerURL = moduleURL(bundle.modules['src/vesseltree-worker.js']
    .replaceAll(treeName, imports[treeName]));
  for (const [path, original] of Object.entries(bundle.modules)) {
    const source = original.replace(/(['"])data\/turn\.jpg\1/g, () => JSON.stringify(imageURL('data/turn.jpg')))
      .replace("new URL('./vesseltree-worker.js', import.meta.url)", JSON.stringify(workerURL));
    imports['@pterion/' + path] ||= moduleURL(source);
  }
  const map = document.createElement('script');
  map.type = 'importmap'; map.textContent = JSON.stringify({ imports });
  document.head.append(map);
  const start = document.createElement('script'); start.type = 'module';
  start.textContent = `
    await import('@pterion/src/main.js');
    await import('@pterion/src/compete/compete.js');
    await import('@pterion/src/feedback.js');
  `;
  document.body.append(start);
  document.getElementById('pterion-bundle').remove();
})();
"""


def build(output, allow_remote=False):
    missing = [path for path in REQUIRED if not (ROOT / path).is_file()]
    if missing and not allow_remote:
        raise SystemExit("Missing assets (use --allow-remote for an online preview): " + ", ".join(missing))
    modules = {str(path.relative_to(ROOT)): module_source(str(path.relative_to(ROOT)))
               for directory in (ROOT / "src", ROOT / "vendor") for path in sorted(directory.rglob("*.js"))}
    paths = sorted(path for path in (ROOT / "data").rglob("*") if path.is_file())
    paths += [ROOT / "compete/agents.md", ROOT / "LICENSE.md"]
    assets = {str(path.relative_to(ROOT)): {"type": mimetypes.guess_type(path.name)[0] or "application/octet-stream",
              "data": base64.b64encode(path.read_bytes()).decode()} for path in paths}
    bundle = {"modules": modules, "assets": assets, "remote": {path: UPSTREAM + path for path in missing}}
    html = (ROOT / "index.html").read_text()
    html = re.sub(r'<script type="importmap">.*?</script>', '', html, flags=re.S)
    html = re.sub(r'<script type="module">.*?</script>', '', html, flags=re.S)
    html = re.sub(r'<link[^>]+href="https://fonts\.[^>]+>\s*', '', html)
    for path in ("src/style.css", "src/compete/style.css"):
        html = html.replace(f'<link rel="stylesheet" href="{path}">', '<style>\n' + (ROOT / path).read_text() + '\n</style>')
    icon = "data:image/svg+xml;base64," + base64.b64encode((ROOT / "favicon.svg").read_bytes()).decode()
    html = html.replace('href="favicon.svg"', 'href="' + icon + '"')
    html = html.replace('src="data/splash.jpg"', 'data-preview-src="data/splash.jpg"')
    html = html.replace('<title>Pterion</title>', '<title>Pterion · preview</title>')
    script = '<script id="pterion-bundle" type="application/json">' + js_json(bundle) + '</script>\n<script>' + BOOT + '</script>\n'
    html = html.replace('</body>', script + '</body>')
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(html)
    print(f"{output}: {output.stat().st_size:,} bytes; {len(modules)} modules, {len(assets)} embedded assets")
    print("Online fallback: " + ", ".join(missing) if missing else "Fully offline; no external assets or services.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("/tmp/pterion-preview.html"))
    parser.add_argument("--allow-remote", action="store_true")
    args = parser.parse_args()
    build(args.output.resolve(), args.allow_remote)
