import { createSessionPorts } from '../../session-ports';

const ports = createSessionPorts('zoom-media-port', 'Zoom output');
export const waitForZoomMediaPort = ports.wait;
export const discardZoomMediaPort = ports.discard;

/**
 * Forwards Zoom media to a main-owned MessagePortMain. Electron currently drops
 * the entire renderer message when an ArrayBuffer is in the transfer list:
 * https://github.com/electron/electron/issues/34905
 */
export function postZoomMediaMessage(port: Pick<MessagePort, 'postMessage'>, message: unknown): void {
  port.postMessage(message);
}
