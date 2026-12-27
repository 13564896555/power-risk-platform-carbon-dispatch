import { useDataFetch } from './useDataFetch';
import { REPLAY_DATA_URL } from '../services/replayData';
import type { ReplayPayload } from '../services/replayData';

export function useReplayData() {
  return useDataFetch<ReplayPayload>(REPLAY_DATA_URL);
}
