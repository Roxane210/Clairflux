import {
  computeForecast,
  type ComputeForecastInput,
  type ForecastHorizon,
  type ForecastResponse,
  type WhatIfScenario,
} from '@clairflux/shared';

export type ForecastBaselineInput = Omit<ComputeForecastInput, 'horizon' | 'whatIf'>;

export type ForecastWorkerRequest =
  | {
      readonly type: 'setBaseline';
      readonly baseline: ForecastBaselineInput;
    }
  | {
      readonly type: 'compute';
      readonly requestId: number;
      readonly horizon: ForecastHorizon;
      readonly whatIf: WhatIfScenario;
    }
  | {
      readonly type: 'computeFull';
      readonly requestId: number;
      readonly input: ComputeForecastInput;
    };

export type ForecastWorkerResponse =
  | {
      readonly requestId: number;
      readonly ok: true;
      readonly result: ForecastResponse;
    }
  | {
      readonly requestId: number;
      readonly ok: false;
      readonly error: string;
    };

let cachedBaseline: ForecastBaselineInput | null = null;

const workerScope: {
  onmessage: ((event: MessageEvent<ForecastWorkerRequest>) => void) | null;
  postMessage: (message: ForecastWorkerResponse) => void;
} = globalThis as unknown as {
  onmessage: ((event: MessageEvent<ForecastWorkerRequest>) => void) | null;
  postMessage: (message: ForecastWorkerResponse) => void;
};

workerScope.onmessage = (event: MessageEvent<ForecastWorkerRequest>): void => {
  const payload = event.data;
  try {
    if (payload.type === 'setBaseline') {
      cachedBaseline = payload.baseline;
      return;
    }
    if (payload.type === 'compute') {
      if (cachedBaseline === null) {
        workerScope.postMessage({
          requestId: payload.requestId,
          ok: false,
          error: 'Baseline projection non initialisée.',
        });
        return;
      }
      const result = computeForecast({
        ...cachedBaseline,
        horizon: payload.horizon,
        whatIf: payload.whatIf,
      });
      workerScope.postMessage({ requestId: payload.requestId, ok: true, result });
      return;
    }
    const result = computeForecast(payload.input);
    workerScope.postMessage({ requestId: payload.requestId, ok: true, result });
  } catch (error: unknown) {
    const requestId = payload.type === 'setBaseline' ? 0 : payload.requestId;
    workerScope.postMessage({
      requestId,
      ok: false,
      error: error instanceof Error ? error.message : 'Erreur lors du calcul de projection.',
    });
  }
};
