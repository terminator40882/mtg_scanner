// Lädt die PP-OCRv5-Modelle (Apache-2.0) von Hugging Face nach public/models,
// prüft die SHA-256-Prüfsummen und schreibt das Zeichenwörterbuch als JSON.
// FP16-Varianten erzeugt anschließend scripts/optimize_models.py (Python).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseCharacterDict } from '../src/lib/ocr-core.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'models');

const MODELS = [
  {
    out: 'det.onnx',
    repo: 'PaddlePaddle/PP-OCRv5_mobile_det_onnx',
    rev: 'e6f4fa85f00e168c862bc462aebca69eef9b3d3d',
    sha256: 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d',
  },
  {
    out: 'rec.onnx',
    repo: 'PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx',
    rev: '3fafbc3b5dcf93dd72add9f48368be8a3a2cd33b',
    sha256: 'b5f833dfc5d0eb71da397b4efa06ebeee9b431b690a47d6af40d77d8eabc557f',
    dict: true,
  },
];

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

async function download(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'mtg-scanner-build/1.0' } });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 4) throw new Error(`${url}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  for (const m of MODELS) {
    const target = join(OUT, m.out);
    const base = `https://huggingface.co/${m.repo}/resolve/${m.rev}`;
    if (!existsSync(target) || sha(readFileSync(target)) !== m.sha256) {
      console.log('Lade', m.repo);
      const buf = await download(`${base}/inference.onnx`);
      if (sha(buf) !== m.sha256) throw new Error(`Prüfsumme falsch für ${m.repo}`);
      writeFileSync(target, buf);
    }
    if (m.dict) {
      const yml = (await download(`${base}/inference.yml`)).toString('utf8');
      writeFileSync(join(OUT, 'rec-dict.json'), JSON.stringify(parseCharacterDict(yml)));
    }
  }
  if (process.env.SKIP_FP16) return;
  const py = process.env.PYTHON || 'python3';
  const r = spawnSync(py, [join(ROOT, 'scripts', 'optimize_models.py'), OUT], { stdio: 'inherit' });
  if (r.status !== 0) {
    console.warn('FP16-Varianten konnten nicht erzeugt werden (pip install onnx onnxruntime). Die App nutzt dann FP32.');
    if (process.env.CI) process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
