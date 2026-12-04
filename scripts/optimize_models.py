"""Erzeugt aus den FP32-PP-OCR-Modellen FP16-Varianten für WebGPU.

Ein- und Ausgänge bleiben float32, intern wird mit halber Genauigkeit gerechnet.
Gemessen: gleiche Erkennungsergebnisse wie FP32 bei halber Dateigröße.
(INT8-Quantisierung wurde getestet und verworfen: auf dem CPU-Pfad nicht
schneller, aber der Detektor verliert Titelzeilen.)

Nutzung: python scripts/optimize_models.py public/models
"""
import sys
from pathlib import Path

import onnx
from onnxruntime.transformers.float16 import convert_float_to_float16


def main(model_dir: str) -> None:
    d = Path(model_dir)
    for name in ("det", "rec"):
        src = d / f"{name}.onnx"
        fp16 = convert_float_to_float16(onnx.load(str(src)), keep_io_types=True)
        onnx.save(fp16, str(d / f"{name}.fp16.onnx"))
        for f in sorted(d.glob(f"{name}*.onnx")):
            print(f"{f.name}: {f.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "public/models")
