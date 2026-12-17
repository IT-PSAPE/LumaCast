import { host } from '@lumacast/stream-host';
import { ipcRenderer } from 'electron';

export const studio = [host, ipcRenderer];
