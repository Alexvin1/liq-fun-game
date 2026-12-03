// `/blog` itself — see deploy/pages-proxy.js.
import { proxy } from '../../deploy/pages-proxy.js';

export const onRequest = proxy;
