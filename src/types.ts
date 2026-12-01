export type DevicePlatform = 'iOS' | 'Android' | 'Desktop';

export interface DeviceInfo {
  id: string;
  name: string;
  platform: DevicePlatform;
  busy: boolean;
}

export type MirrorSessionState = 'idle' | 'waiting' | 'sharing' | 'receiving';

export interface IncomingRequest {
  fromId: string;
  fromName: string;
}

export interface ActivePeer {
  id: string;
  name: string;
}

export interface StreamIssue {
  message: string;
  severity: 'warning' | 'error';
}

