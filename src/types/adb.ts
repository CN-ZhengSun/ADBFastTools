export type Device = {
  id: string;
  state: string;
  name?: string;
  androidVersion?: string;
  apiLevel?: string;
  statusLabel?: string;
  displayName?: string;
};

export type ExecuteCommandFn = (
  cmd: string,
  device?: string,
  silent?: boolean
) => Promise<any>;

export type AddLogFn = (msg: string) => void;

export type StartStreamFn = (
  cmd: string,
  deviceOverride?: string,
  filters?: string[]
) => void;
