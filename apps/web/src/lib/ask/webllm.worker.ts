/**
 * The in-browser model runs here, off the main thread, so a long generation
 * never freezes the grid or the editor.
 */
import { WebWorkerMLCEngineHandler } from '@mlc-ai/web-llm';

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (message: MessageEvent) => handler.onmessage(message);
