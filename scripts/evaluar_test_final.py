"""Evaluación final única del candidato F22 seed 14 sobre la partición test.

Protocolo (D6 del plan DL + convención 2 del repo):

1. Modo ``--particion val``: reproduce la cascada F22 sobre la partición de
   validación del split activo F20 y compara contra las métricas publicadas
   (preflight). Si la reproducción difiere, aborta con exit != 0 y el test
   nunca se consulta. Luego ajusta temperature scaling sobre val y congela la
   configuración en ``temperature.json``.
2. Modo ``--particion test``: exige ``temperature.json`` congelado, ejecuta la
   inferencia UNA sola vez sobre test y produce la batería §8.2 completa más
   ``kpi.json`` con el mismo esquema de tres flags del experimento clásico
   (``results/fase2_pipeline/experimento_corpus/kpi.json``).

Regla de composición de la distribución 5-clases (definida a priori, antes de
consultar test): la distribución final de cada ventana es la del especialista
que toma la decisión en la cascada F22 — el gate Paced F20 cuando el gate se
aplica, la red morfológica en los demás casos. Es exactamente la semántica de
``source_probabilities`` de ``inference.combine_predictions`` del bundle.

Semántica de entrada replicada del entrenamiento (F15/F20/F22):

- morfología: registro ZZU crudo → cadena F6 (HP 0.5 / notch 50 / LP 40,
  fase cero) sobre el registro completo → ventana 10 s → cuantización int16
  con 1 µV/LSB (idéntica a ``empaquetar_shards_dl.cuantizar``) → z-score por
  derivación con estadísticos train → derivaciones ausentes en cero;
- rama HF: mismas ventanas tomadas del ECG crudo sin filtrar, ocho variables
  ``extraer_features_hf`` → log1p → z-score (estadísticos train del split
  activo) → recorte ±8.

Uso:

    uv run --with torch --with wfdb --with matplotlib \
        python scripts/evaluar_test_final.py --particion val
    uv run --with torch --with wfdb --with matplotlib \
        python scripts/evaluar_test_final.py --particion test
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ / 'src'))
sys.path.insert(0, str(RAIZ / 'contrib' / 'carlos' / 'f22_seed14'))

from inference import MORPHOLOGY_INDICES, combine_predictions  # noqa: E402
from model import CLASSES  # noqa: E402
from ecg_pipeline import io, preprocess  # noqa: E402
from ecg_pipeline.pacing import extraer_features_hf  # noqa: E402

INDICE_VT = CLASSES.index('VT')
INDICE_PACED = CLASSES.index('Paced')
CLASES = list(CLASSES)

# Métricas de validación publicadas para el candidato F22 seed 14
# (contrib/carlos/f22_seed14/model_card.md y docs/resultados_dl_f23.md).
REPRODUCCION_ESPERADA = {
    'macro': 0.6125,
    'Sinusal': 0.6215,
    'SVT': 0.5385,
    'VT': 0.4857,
    'Paced': 0.7368,
    'Otro': 0.6800,
}
TOLERANCIA = 0.005

AUTORIZACION = (
    'Evaluación final autorizada por el equipo el 2026-11-28 (jefe de '
    'proyecto; decisión "test_f22" en bitácora de la sesión). El test se '
    'consulta una única vez y los umbrales se congelan antes de la consulta.'
)


def _cargar_split(particion: str, limite: int | None) -> pd.DataFrame:
    """Ventanas (manifiesto DL) de la partición pedida, en orden canónico."""
    manifiesto = pd.read_csv(RAIZ / 'results/dl/manifiesto.csv')
    splits = pd.read_csv(RAIZ / 'results/dl/splits_f20_active.csv')
    mapa = dict(zip(splits.iloc[:, 0].astype(str), splits['particion']))
    manifiesto['particion'] = manifiesto['paciente'].map(mapa)
    if manifiesto['particion'].isna().any():
        raise ValueError('paciente del manifiesto sin partición asignada')
    df = manifiesto[manifiesto['particion'] == particion].copy()
    esperado = {'val': 5646, 'test': 5571}[particion]
    if limite:
        df = df.head(limite)
    elif len(df) != esperado:
        raise ValueError(
            f'partición {particion}: {len(df)} ventanas, se esperaban {esperado}')
    indice = pd.read_csv(RAIZ / 'results/fase2_pipeline/corpus/indice_ventanas.csv')
    indice = indice.sort_values(['registro', 'inicio_muestra'],
                                kind='stable').reset_index(drop=True)
    indice['_k'] = indice.groupby('registro').cumcount()
    indice['window_id'] = indice['registro'] + '_' + indice['_k'].map(
        lambda k: f'{k:05d}')
    df = df.merge(
        indice[['window_id', 'inicio_muestra', 'fin_muestra', 'clase',
                'calidad_dudosa']],
        on='window_id', how='left', validate='one_to_one')
    if df['inicio_muestra'].isna().any():
        faltan = df.loc[df['inicio_muestra'].isna(), 'window_id'].head(5).tolist()
        raise ValueError(f'ventanas sin índice: {faltan}…')
    # La etiqueta del manifiesto (usada en entrenamiento) debe coincidir con
    # la del índice; cualquier divergencia aborta antes de gastar cómputo.
    divergen = df[df['clase_x'] != df['clase_y']]
    if len(divergen):
        raise ValueError(
            f'etiqueta manifiesto ≠ índice en {len(divergen)} ventanas')
    df = df.rename(columns={'clase_x': 'clase'})
    return df.drop(columns=['clase_y']).reset_index(drop=True)


def _procesar_registro(tarea: tuple) -> dict:
    """Registro → ventanas cuantizadas (morfología) y features HF (crudo)."""
    registro, filas = tarea
    x, fs, _ = io.cargar_registro_zzu(registro)
    y = preprocess.preprocesar(x, preprocess.FilterSpec(fs=int(fs)))
    filas_out = []
    for window_id, ini, fin in filas:
        ini, fin = int(ini), int(fin)
        q = np.clip(np.rint(y[ini:fin].T * 1000.0), -32767, 32767).astype(np.int16)
        hf = extraer_features_hf(x[ini:fin], int(fs))
        filas_out.append({
            'window_id': window_id,
            'morph': q,  # [12, 5000] int16, 1 µV/LSB
            'hf': np.asarray([hf[n] for n in (
                'espiculas_n', 'hf_rms_mediana', 'hf_rms_max', 'hf_q995_mediana',
                'hf_q995_max', 'slew_q999_mediana', 'slew_q999_max',
                'sincronia_hf_q999')], dtype=np.float64),
        })
    return {'registro': registro, 'ventanas': filas_out}


def _predecir(df: pd.DataFrame, pesos: Path, jobs: int, batch: int) -> pd.DataFrame:
    """Inferencia de la cascada F22 sobre todas las ventanas de ``df``."""
    import torch

    from inference import F22Predictor

    torch.set_num_threads(max(1, jobs))
    predictor = F22Predictor(weights_dir=pesos, device='cpu')
    media_ecg = np.asarray(predictor.ecg_norm['media_mv'], dtype=np.float64)[:, None]
    desv_ecg = np.asarray(predictor.ecg_norm['desv_mv'], dtype=np.float64)[:, None]
    media_hf = np.asarray(predictor.hf_norm['media_train'], dtype=np.float64)
    desv_hf = np.asarray(predictor.hf_norm['desv_train'], dtype=np.float64)

    tareas = [(reg, list(zip(g['window_id'], g['inicio_muestra'],
                             g['fin_muestra'])))
              for reg, g in df.groupby('registro', sort=False)]
    from concurrent.futures import ProcessPoolExecutor
    resultados: dict[str, list[dict]] = {}
    with ProcessPoolExecutor(max_workers=jobs) as pool:
        for n, salida in enumerate(pool.map(_procesar_registro, tareas,
                                            chunksize=1), start=1):
            resultados[salida['registro']] = salida['ventanas']
            if n % 100 == 0 or n == len(tareas):
                print(f'  preproceso {n}/{len(tareas)} registros', flush=True)

    morf_probas = np.zeros((len(df), len(CLASSES)))
    gate_probas = np.zeros((len(df), len(CLASSES)))
    for ini in range(0, len(df), batch):
        bloque = df.iloc[ini:ini + batch]
        x_morf = np.stack([
            resultados[r][i]['morph'] for r, i in
            zip(bloque['registro'], bloque['_pos_registro'])])
        x_hf = np.stack([resultados[r][i]['hf'] for r, i in
                         zip(bloque['registro'], bloque['_pos_registro'])])
        presentes = np.abs(x_morf).max(axis=2) > 0
        vals = x_morf.astype(np.float64) / 1000.0
        vals = (vals - media_ecg) / desv_ecg
        vals[~presentes] = 0.0
        hf = np.log1p(x_hf)
        hf = np.clip((hf - media_hf) / desv_hf, -8.0, 8.0)
        with torch.inference_mode():
            t_morf = torch.from_numpy(vals.astype(np.float32))
            t_hf = torch.from_numpy(hf.astype(np.float32))
            morf_probas[ini:ini + batch] = (
                predictor.morphology_model(t_morf).softmax(1).numpy())
            gate_probas[ini:ini + batch] = (
                predictor.paced_model(t_morf, t_hf).softmax(1).numpy())
        if (ini // batch) % 10 == 0:
            print(f'  inferencia {ini + len(bloque)}/{len(df)} ventanas',
                  flush=True)

    salida = df[['window_id', 'paciente', 'registro', 'clase',
                 'calidad_dudosa']].copy()
    salida = salida.rename(columns={'clase': 'clase_real'})
    for j, c in enumerate(CLASSES):
        salida[f'prob_morf_{c}'] = morf_probas[:, j]
        salida[f'prob_gate_{c}'] = gate_probas[:, j]
    decisiones, fuente_gate = [], []
    for m, g in zip(morf_probas, gate_probas):
        d = combine_predictions(m, g)
        decisiones.append(d['class'])
        fuente_gate.append(d['paced_gate_applied'])
    salida['clase_pred'] = decisiones
    fuente = np.where(np.asarray(fuente_gate)[:, None], gate_probas,
                      morf_probas)
    for j, c in enumerate(CLASSES):
        salida[f'prob_final_{c}'] = fuente[:, j]
    salida['fuente_gate'] = fuente_gate
    return salida


def _metricas_clase(y_true: np.ndarray, y_pred: np.ndarray,
                    clases: list[str]) -> dict:
    out = {}
    for c in clases:
        tp = int(np.sum((y_pred == c) & (y_true == c)))
        fn = int(np.sum((y_pred != c) & (y_true == c)))
        fp = int(np.sum((y_pred == c) & (y_true != c)))
        tn = int(np.sum((y_pred != c) & (y_true != c)))
        out[c] = {
            'sensibilidad': tp / (tp + fn) if tp + fn else float('nan'),
            'especificidad': tn / (tn + fp) if tn + fp else float('nan'),
            'f1': 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else float('nan'),
            'soporte': tp + fn,
        }
    return out


def _macro(metricas: dict) -> dict:
    return {m: float(np.nanmean([v[m] for v in metricas.values()]))
            for m in ('sensibilidad', 'especificidad', 'f1')}


def _voto_mayoritario(pred: pd.DataFrame) -> pd.DataFrame:
    filas = []
    for (reg, real), g in pred.groupby(['registro', 'clase_real']):
        filas.append({'registro': reg, 'clase_real': real,
                      'clase_pred': g['clase_pred'].value_counts().idxmax(),
                      'n_ventanas': len(g)})
    return pd.DataFrame(filas)


def _reproduccion_val(pred: pd.DataFrame) -> dict:
    y = pred['clase_real'].to_numpy()
    yp = pred['clase_pred'].to_numpy()
    metricas = _metricas_clase(y, yp, CLASES)
    macro = _macro(metricas)
    obtenido = {'macro': macro['f1'], **{c: metricas[c]['f1'] for c in CLASSES}}
    desvios = {k: obtenido[k] - v for k, v in REPRODUCCION_ESPERADA.items()}
    fuera = {k: (obtenido[k], v) for k, v in REPRODUCCION_ESPERADA.items()
             if abs(desvios[k]) > TOLERANCIA}
    return {'obtenido': obtenido, 'esperado': dict(REPRODUCCION_ESPERADA),
            'desvio': desvios, 'fuera_de_tolerancia': fuera,
            'tolerancia': TOLERANCIA}


def _ajustar_temperatura(prob: np.ndarray, y: np.ndarray) -> float:
    """Temperature scaling por NLL sobre la distribución compuesta de val."""
    from scipy.optimize import minimize_scalar

    logp = np.log(prob + 1e-12)
    yy = np.asarray([CLASSES.index(v) for v in y])

    def nll(t: float) -> float:
        z = logp / t
        z = z - z.max(axis=1, keepdims=True)
        p = np.exp(z)
        p /= p.sum(axis=1, keepdims=True)
        return float(-np.mean(np.log(p[np.arange(len(yy)), yy] + 1e-300)))

    res = minimize_scalar(nll, bounds=(0.05, 20.0), method='bounded',
                          options={'xatol': 1e-4})
    return float(res.x)


def _aplicar_temperatura(prob: np.ndarray, t: float) -> np.ndarray:
    z = np.log(prob + 1e-12) / t
    z = z - z.max(axis=1, keepdims=True)
    p = np.exp(z)
    return p / p.sum(axis=1, keepdims=True)


def _bateria(pred: pd.DataFrame, temperatura: float | None,
             particion: str) -> dict:
    """Batería §8.2 completa sobre probabilidades finales (con T si aplica)."""
    cols = [f'prob_final_{c}' for c in CLASSES]
    prob = pred[cols].to_numpy()
    if temperatura is not None:
        prob = _aplicar_temperatura(prob, temperatura)
    y = pred['clase_real'].to_numpy()
    yp = pred['clase_pred'].to_numpy()

    por_clase = _metricas_clase(y, yp, CLASES)
    macro = _macro(por_clase)
    brier = float(np.mean([
        np.mean((prob[:, j] - (y == c).astype(float)) ** 2)
        for j, c in enumerate(CLASSES)]))

    # IC bootstrap por clusters de registro (igual que models._resultado).
    rng = np.random.default_rng(42)
    regs = np.unique(pred['registro'])
    idx_por_reg = {r: np.flatnonzero(pred['registro'].to_numpy() == r)
                   for r in regs}
    macros = []
    for _ in range(1000):
        muestra = rng.choice(regs, size=regs.size, replace=True)
        idx = np.concatenate([idx_por_reg[r] for r in muestra])
        met = _metricas_clase(y[idx], yp[idx], CLASES)
        macros.append(np.nanmean([v['f1'] for v in met.values()]))
    ic = {'f1_macro_p2.5': float(np.percentile(macros, 2.5)),
          'f1_macro_p97.5': float(np.percentile(macros, 97.5))}

    confiabilidad = {}
    for j, c in enumerate(CLASSES):
        positivos = (y == c).astype(float)
        p = prob[:, j]
        bordes = np.linspace(0.0, 1.0, 11)
        fracciones, medias = [], []
        for a, b in zip(bordes[:-1], bordes[1:]):
            m = (p >= a) & (p < b) if b < 1.0 else (p >= a) & (p <= b)
            fracciones.append(float(positivos[m].mean()) if m.any() else 0.0)
            medias.append(float(p[m].mean()) if m.any() else 0.0)
        confiabilidad[c] = {'fraccion_positivos': fracciones,
                            'prob_media': medias}

    voto = _voto_mayoritario(pred)
    por_clase_reg = _metricas_clase(voto['clase_real'].to_numpy(),
                                    voto['clase_pred'].to_numpy(), CLASES)
    macro_reg = _macro(por_clase_reg)

    matriz_ventana = pd.crosstab(pd.Categorical(y, CLASES),
                                 pd.Categorical(yp, CLASES),
                                 dropna=False).reindex(index=CLASES,
                                                       columns=CLASES,
                                                       fill_value=0)
    matriz_registro = pd.crosstab(
        pd.Categorical(voto['clase_real'], CLASES),
        pd.Categorical(voto['clase_pred'], CLASES),
        dropna=False).reindex(index=CLASES, columns=CLASES, fill_value=0)
    return {
        'particion': particion,
        'nivel_primario': 'ventana',
        'n_ventanas': int(len(pred)),
        'n_registros': int(voto['registro'].nunique()),
        'por_clase': por_clase,
        'macro': macro,
        'brier': brier,
        'ic_bootstrap': ic,
        'confiabilidad': confiabilidad,
        'registro_voto': {'por_clase': por_clase_reg, 'macro': macro_reg},
        'matriz_ventanas': matriz_ventana.values.tolist(),
        'matriz_registros': matriz_registro.values.tolist(),
        'temperatura_aplicada': temperatura,
    }


def _kpi(bateria: dict) -> dict:
    """Mismos tres flags del experimento clásico + detalle de criterios."""
    macro = bateria['macro']
    se_sp = macro['sensibilidad'] >= 0.85 and macro['especificidad'] >= 0.85
    f1_sin = bateria['por_clase']['Sinusal']['f1']
    f1_svt = bateria['por_clase']['SVT']['f1']
    f1_clase = f1_sin >= 0.80 and f1_svt >= 0.80
    brier_ok = bateria['brier'] < 0.2
    return {
        'se_sp': bool(se_sp),
        'f1_por_clase': bool(f1_clase),
        'brier': bool(brier_ok),
        'nivel': 'ventana',
        'criterios': {
            'se_sp': {
                'umbral': 'macro sensibilidad ≥ 0,85 y macro especificidad ≥ 0,85',
                'macro_sensibilidad': macro['sensibilidad'],
                'macro_especificidad': macro['especificidad'],
            },
            'f1_por_clase': {
                'umbral': ('F1 ≥ 0,80 en Sinusal y SVT (enmienda del KPI '
                           'aprobada por el experto, oct-2026; alcance v2.0 '
                           'objetivo 5). VT y Paced se reportan como '
                           'detectores binarios de caso de estudio.'),
                'f1_sinusal': f1_sin,
                'f1_svt': f1_svt,
            },
            'brier': {
                'umbral': 'Brier multiclase < 0,2 con temperature scaling (val)',
                'valor': bateria['brier'],
            },
        },
        'protocolo': {
            'modelo': 'F22 seed 14 (release f22-seed14-v1)',
            'split': 'test ZZU por paciente, split activo F20 (inmutable)',
            'consultas_test': 1,
            'autorizacion': AUTORIZACION,
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--particion', choices=('val', 'test'), required=True)
    parser.add_argument('--pesos', type=Path,
                        default=RAIZ / 'contrib/carlos/f22_seed14/weights')
    parser.add_argument('--salida', type=Path,
                        default=RAIZ / 'results/dl/evaluacion_test_final')
    parser.add_argument('--jobs', type=int, default=4)
    parser.add_argument('--batch', type=int, default=64)
    parser.add_argument('--limite', type=int, default=None,
                        help='solo para humo: primeras N ventanas')
    args = parser.parse_args()

    tz = ZoneInfo('America/Santiago')
    ahora = datetime.now(tz).isoformat(timespec='seconds')
    args.salida.mkdir(parents=True, exist_ok=True)
    df = _cargar_split(args.particion, args.limite)
    pos = {}
    for reg, g in df.groupby('registro', sort=False):
        for k, idx in enumerate(g.index):
            pos[idx] = k
    df['_pos_registro'] = pd.Series(pos)
    print(f'partición {args.particion}: {len(df)} ventanas, '
          f"{df['registro'].nunique()} registros", flush=True)

    pred = _predecir(df, args.pesos, args.jobs, args.batch)
    pred_path = args.salida / f'predicciones_{args.particion}.csv'
    pred.to_csv(pred_path, index=False)

    if args.particion == 'val':
        rep = _reproduccion_val(pred)
        (args.salida / 'reproduccion_val.json').write_text(
            json.dumps(rep, indent=2, ensure_ascii=False) + '\n')
        print(json.dumps(rep['obtenido'], indent=2))
        if rep['fuera_de_tolerancia']:
            print('REPRODUCCIÓN FUERA DE TOLERANCIA — test no se consulta:',
                  json.dumps(rep['fuera_de_tolerancia'], indent=2))
            raise SystemExit(2)
        prob = pred[[f'prob_final_{c}' for c in CLASSES]].to_numpy()
        t = _ajustar_temperatura(prob, pred['clase_real'].to_numpy())
        config = {
            'temperatura': t,
            'regla': ('distribución final = distribución del especialista '
                      'decidor de la cascada F22 (gate F20 si el gate se '
                      'aplica, morfología en caso contrario), escalada con '
                      'temperature scaling ajustado por NLL en val'),
            'ajustada_en': 'val del split activo F20 (5.646 ventanas)',
            'nll_val': None,
            'fecha': ahora,
            'congelado': True,
            'autorizacion': AUTORIZACION,
            'reproduccion_val': rep['obtenido'],
        }
        (args.salida / 'temperature.json').write_text(
            json.dumps(config, indent=2, ensure_ascii=False) + '\n')
        print(f'temperatura ajustada en val: T = {t:.4f} — configuración '
              'congelada; el siguiente paso consulta test UNA vez.')
        return

    temp_path = args.salida / 'temperature.json'
    if not temp_path.is_file():
        raise SystemExit('falta temperature.json congelado: corre --particion '
                         'val primero; test solo se consulta tras congelar.')
    config = json.loads(temp_path.read_text())
    if not config.get('congelado'):
        raise SystemExit('temperature.json no está congelado')

    bateria = _bateria(pred, float(config['temperatura']), args.particion)
    kpi = _kpi(bateria)
    voto = _voto_mayoritario(pred)
    pd.DataFrame(bateria['matriz_ventanas'], index=CLASES,
                 columns=CLASES).to_csv(
        args.salida / 'matriz_confusion_ventanas.csv')
    pd.DataFrame(bateria['matriz_registros'], index=CLASES,
                 columns=CLASES).to_csv(
        args.salida / 'matriz_confusion_registros.csv')
    voto.to_csv(args.salida / 'voto_registros.csv', index=False)
    _graficar_confiabilidad(bateria, args.salida / 'confiabilidad.png')
    metricas = {**bateria, 'temperature': config, 'fecha': ahora}
    (args.salida / 'metricas_test.json').write_text(
        json.dumps(metricas, indent=2, ensure_ascii=False,
                   default=_json_default) + '\n')
    (args.salida / 'kpi.json').write_text(
        json.dumps(kpi, indent=2, ensure_ascii=False) + '\n')
    print(json.dumps({'kpi': {k: v for k, v in kpi.items()
                              if k in ('se_sp', 'f1_por_clase', 'brier')},
                      'macro': bateria['macro'],
                      'brier': bateria['brier']}, indent=2))


def _json_default(o):
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating,)):
        return float(o)
    if isinstance(o, np.ndarray):
        return o.tolist()
    raise TypeError(type(o))


def _graficar_confiabilidad(bateria: dict, salida: Path) -> None:
    import matplotlib

    matplotlib.use('Agg')
    import matplotlib.pyplot as plt

    fig, ejes = plt.subplots(1, 5, figsize=(22, 4.4), sharey=True)
    for ax, c in zip(ejes, CLASSES):
        conf = bateria['confiabilidad'][c]
        x = conf['prob_media']
        ax.plot([0, 1], [0, 1], linestyle='--', linewidth=1, color='#999999')
        ax.plot(x, conf['fraccion_positivos'], marker='o', markersize=4)
        soporte = bateria['por_clase'][c]['soporte']
        ax.set_title(f'{c} (n={soporte})')
        ax.set_xlabel('probabilidad media')
        ax.set_xlim(0, 1)
        ax.set_ylim(0, 1)
    ejes[0].set_ylabel('fracción positiva')
    fig.tight_layout()
    fig.savefig(salida, dpi=120)
    plt.close(fig)


if __name__ == '__main__':
    main()
