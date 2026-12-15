import { createRoot } from 'react-dom/client';

/**
 * Run React hooks and effects in a component returning null. The installed client renderer still
 * attaches listeners and checks focus on commit. This minimal host has no layout or native UI.
 * Use it in an isolated test process because it sets browser globals for the lifetime of the test.
 */
export function createEmptyRoot() {
  const noOp = () => {};
  const namespaceURI = 'http://www.w3.org/1999/xhtml';
  const document = { nodeType: 9, addEventListener: noOp, removeEventListener: noOp, documentElement: { namespaceURI } };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.document = document;
  globalThis.window = { document, HTMLIFrameElement: class {} };
  document.defaultView = globalThis.window;
  return createRoot({ nodeType: 1, tagName: 'DIV', namespaceURI, ownerDocument: document, addEventListener: noOp });
}
