"""Exporta la cascada F22 seed 14 a ONNX para el portal web (ADR 0005).

Descarga (o reutiliza) los checkpoints del Release `f22-seed14-v1` validando
SHA-256 contra `contrib/carlos/f22_seed14/manifest.json`, los exporta a ONNX
con opset 17 y forma fija [1, 12, 1, 5000] (espacial 2-D, compatible con el
backend WASM de onnxruntime-web), ejecuta la prueba de paridad ONNX vs
PyTorch sobre ventanas reales de validación y escribe:

- `web/public/modelos/f22_morfologia.onnx` y `f22_gate_paced.onnx`
  (excluidos de git: son pesos);
- `web/public/modelos/f22_onnx.json` con hashes, opset y reporte de paridad;
- `contrib/carlos/f22_seed14/manifest_onnx.json` con el par
  (checkpoint → onnx + SHA-256 del .onnx).

Uso:

    uv run --with torch --with onnx --with onnxruntime --with wfdb \
        python ops/scripts/exportar_f22_onnx.py [--salida web/public/modelos]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(RAIZ / 'src'))
sys.path.insert(0, str(RAIZ / 'contrib' / 'carlos' / 'f22_seed14'))

import numpy as np  # noqa: E402

OPSET = 17
PARIDAD_MAX_DESV = 1e-4
POR_CLASE_PARIDAD = {'Sinusal': 6, 'SVT': 6, 'VT': 6, 'Paced': 10, 'Otro': 6}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as f:
        for bloque in iter(lambda: f.read(1 << 20), b''):
            h.update(bloque)
    return h.hexdigest()


def _reemplazar_conv1d(mod):
    """Clona el árbol de módulos con espejo espacial 2-D (wasm-safe)."""
    import copy

    import torch.nn as nn

    hijos = {}
    for nombre, hijo in mod.named_children():
        if isinstance(hijo, nn.Conv1d):
            c2 = nn.Conv2d(hijo.in_channels, hijo.out_channels,
                           kernel_size=(1, hijo.kernel_size[0]),
                           stride=(1, hijo.stride[0]),
                           padding=(0, hijo.padding[0]),
                           dilation=(1, hijo.dilation[0]),
                           groups=hijo.groups, bias=hijo.bias is not None)
            c2.weight.data = hijo.weight.data.unsqueeze(2).clone()
            if hijo.bias is not None:
                c2.bias.data = hijo.bias.data.clone()
            hijos[nombre] = c2
        elif isinstance(hijo, nn.BatchNorm1d):
            b2 = nn.BatchNorm2d(hijo.num_features, eps=hijo.eps,
                                momentum=hijo.momentum,
                                affine=hijo.affine,
                                track_running_stats=hijo.track_running_stats)
            if hijo.affine:
                b2.weight.data = hijo.weight.data.clone()
                b2.bias.data = hijo.bias.data.clone()
            if hijo.track_running_stats:
                b2.running_mean.data = hijo.running_mean.data.clone()
                b2.running_var.data = hijo.running_var.data.clone()
            hijos[nombre] = b2
        elif isinstance(hijo, nn.AdaptiveAvgPool1d):
            hijos[nombre] = nn.AdaptiveAvgPool2d((1, hijo.output_size))
        else:
            hijos[nombre] = _reemplazar_conv1d(hijo)
    clon = copy.deepcopy(mod)
    for nombre, h in hijos.items():
        setattr(clon, nombre, h)
    return clon


def cargar_modelos(pesos: Path):
    import torch

    from inference import F22Predictor

    predictor = F22Predictor(weights_dir=pesos, device='cpu')
    morf_2d = _reemplazar_conv1d(predictor.morphology_model).eval()
    gate_2d = _reemplazar_conv1d(predictor.paced_model).eval()
    return predictor, morf_2d, gate_2d


def ventanas_paridad() -> tuple[list[np.ndarray], list[np.ndarray]]:
    """Ventanas reales de val (semántica shards: filtro F6 + int16 µV)."""
    import pandas as pd

    from ecg_pipeline import io, preprocess

    manifiesto = pd.read_csv(RAIZ / 'results/dl/manifiesto.csv')
    splits = pd.read_csv(RAIZ / 'results/dl/splits_f20_active.csv')
    mapa = dict(zip(splits.iloc[:, 0].astype(str), splits['particion']))
    manifiesto = manifiesto[manifiesto['paciente'].map(mapa) == 'val']
    indice = pd.read_csv(RAIZ / 'results/fase2_pipeline/corpus/indice_ventanas.csv')
    indice = indice.sort_values(['registro', 'inicio_muestra'],
                                kind='stable').reset_index(drop=True)
    indice['_k'] = indice.groupby('registro').cumcount()
    indice['window_id'] = indice['registro'] + '_' + indice['_k'].map(
        lambda k: f'{k:05d}')
    pedidos = []
    for clase, n in POR_CLASE_PARIDAD.items():
        de_clase = manifiesto[manifiesto['clase'] == clase]
        if len(de_clase) < n:
            raise ValueError(f'clase {clase}: {len(de_clase)} < {n} ventanas')
        pedidos.append(de_clase.head(n))
    pedidos = pd.concat(pedidos)
    unidos = pedidos.merge(
        indice[['window_id', 'inicio_muestra', 'fin_muestra']],
        on='window_id', how='left')
    if unidos['inicio_muestra'].isna().any():
        faltan = unidos.loc[unidos['inicio_muestra'].isna(), 'window_id']
        raise ValueError(f'ventanas de paridad sin índice: {list(faltan)}')

    morfs, hfs = [], []
    cache: dict[str, tuple] = {}
    for fila in unidos.itertuples():
        if fila.registro not in cache:
            x, fs, _ = io.cargar_registro_zzu(fila.registro)
            y = preprocess.preprocesar(x, preprocess.FilterSpec(fs=int(fs)))
            cache[fila.registro] = (x, y, int(fs))
            if len(cache) > 8:
                cache.pop(next(iter(cache)))
        x, y, fs = cache[fila.registro]
        ini, fin = int(fila.inicio_muestra), int(fila.fin_muestra)
        q = np.clip(np.rint(y[ini:fin].T * 1000.0), -32767, 32767)
        morfs.append(q.astype(np.float32) / 1000.0)
        from ecg_pipeline.pacing import FEATURES_HF, extraer_features_hf
        hf = extraer_features_hf(x[ini:fin], fs)
        hfs.append(np.asarray([hf[n] for n in FEATURES_HF], dtype=np.float32))
    return morfs, hfs


def main() -> None:
    import onnxruntime as ort
    import torch

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pesos', type=Path,
                        default=RAIZ / 'contrib/carlos/f22_seed14/weights')
    parser.add_argument('--salida', type=Path,
                        default=RAIZ / 'web/public/modelos')
    args = parser.parse_args()
    args.salida.mkdir(parents=True, exist_ok=True)

    predictor, morf_2d, gate_2d = cargar_modelos(args.pesos)
    manifiesto = predictor.manifest

    dummy_x = torch.randn(1, 12, 1, 5000)
    dummy_hf = torch.randn(1, 8)
    rutas = {}
    for nombre, modelo, entradas in (
            ('f22_morfologia.onnx', morf_2d, (dummy_x,)),
            ('f22_gate_paced.onnx', gate_2d, (dummy_x, dummy_hf))):
        path = args.salida / nombre
        with torch.inference_mode():
            torch.onnx.export(
                modelo, entradas, path, input_names=['ecg'] + (
                    ['hf'] if len(entradas) == 2 else []),
                output_names=['logits'], opset_version=OPSET,
                dynamo=False)
        rutas[nombre] = path
        print(f'exportado {path.name} ({path.stat().st_size / 1e6:.1f} MB)')

    # --- paridad ONNX vs PyTorch sobre ventanas reales ---
    morfs, hfs = ventanas_paridad()
    norm = predictor.ecg_norm
    hf_norm = predictor.hf_norm
    media = np.asarray(norm['media_mv'], dtype=np.float64)[:, None]
    desv = np.asarray(norm['desv_mv'], dtype=np.float64)[:, None]
    media_hf = np.asarray(hf_norm['media_train'])
    desv_hf = np.asarray(hf_norm['desv_train'])
    ses_morf = ort.InferenceSession(str(rutas['f22_morfologia.onnx']),
                                    providers=['CPUExecutionProvider'])
    ses_gate = ort.InferenceSession(str(rutas['f22_gate_paced.onnx']),
                                    providers=['CPUExecutionProvider'])
    desvio_max, iguales = 0.0, 0
    for x_morf, x_hf in zip(morfs, hfs):
        presentes = np.abs(x_morf).max(axis=1) > 0
        vals = (x_morf.astype(np.float64) - media) / desv
        vals[~presentes] = 0.0
        hf = np.clip((np.log1p(x_hf) - media_hf) / desv_hf, -8.0, 8.0)
        t_morf = torch.from_numpy(vals.astype(np.float32)[None, :, None, :])
        t_hf = torch.from_numpy(hf.astype(np.float32)[None])
        with torch.inference_mode():
            p_torch = torch.softmax(
                predictor.morphology_model(t_morf[:, :, 0, :]), 1)[0].numpy()
            g_torch = torch.softmax(
                predictor.paced_model(t_morf[:, :, 0, :], t_hf), 1)[0].numpy()
        p_onnx = torch.softmax(
            torch.from_numpy(ses_morf.run(None, {'ecg': t_morf.numpy()})[0][0]),
            0).numpy()
        g_onnx = torch.softmax(torch.from_numpy(
            ses_gate.run(None, {'ecg': t_morf.numpy(),
                                'hf': t_hf.numpy()})[0][0]), 0).numpy()
        desvio_max = max(desvio_max, float(np.abs(p_onnx - p_torch).max()),
                         float(np.abs(g_onnx - g_torch).max()))
        if (p_onnx.argmax() == p_torch.argmax()
                and g_onnx.argmax() == g_torch.argmax()):
            iguales += 1
    print(f'paridad: desvio max {desvio_max:.3e}; '
          f'{iguales}/{len(morfs)} decisiones iguales')
    if desvio_max > PARIDAD_MAX_DESV or iguales != len(morfs):
        raise SystemExit('paridad ONNX vs PyTorch fuera de tolerancia')

    mapa_onnx = {'f22_morfologia_seed14.pt': 'f22_morfologia.onnx',
                 'f20_gate_paced_seed14.pt': 'f22_gate_paced.onnx'}
    import shutil

    raiz_ort = RAIZ / 'web/node_modules/onnxruntime-web/dist'
    destino_ort = RAIZ / 'web/public/modelos/ort'
    destino_ort.mkdir(parents=True, exist_ok=True)
    for nombre in raiz_ort.glob('ort-wasm-simd-threaded*.*'):
        shutil.copy2(nombre, destino_ort / nombre.name)

    reporte = {
        'version': manifiesto['model_version'],
        'opset': OPSET,
        'forma_entrada': [1, 12, 1, 5000],
        'runtime_wasm': {
            'nombre': 'ort-wasm-simd-threaded.wasm',
            'sha256': sha256(RAIZ / 'web/public/modelos/ort/ort-wasm-simd-threaded.wasm'),
        },
        'artefactos': [
            {'checkpoint': a['file'],
             'checkpoint_sha256': a['sha256'],
             'onnx': mapa_onnx[a['file']],
             'onnx_sha256': sha256(rutas[mapa_onnx[a['file']]])}
            for a in manifiesto['artifacts']],
        'paridad': {'ventanas': len(morfs), 'desvio_max': desvio_max,
                    'decisiones_iguales': iguales,
                    'tolerancia': PARIDAD_MAX_DESV},
    }
    (args.salida / 'f22_onnx.json').write_text(
        json.dumps(reporte, indent=2, ensure_ascii=False) + '\n')
    (RAIZ / 'contrib/carlos/f22_seed14/manifest_onnx.json').write_text(
        json.dumps(reporte, indent=2, ensure_ascii=False) + '\n')
    print('manifiestos actualizados: web/public/modelos/f22_onnx.json, '
          'contrib/carlos/f22_seed14/manifest_onnx.json')


if __name__ == '__main__':
    main()
