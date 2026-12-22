import { createSessionPorts } from '../session-ports';

const ports = createSessionPorts('ndi-media-port', 'NDI');
export const waitForNdiMediaPort = ports.wait;
export const discardNdiMediaPort = ports.discard;
