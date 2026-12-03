// A shared liquidation card and its page — see server/share.ts.
import { proxy } from '../../deploy/pages-proxy.js';

export const onRequest = proxy;
