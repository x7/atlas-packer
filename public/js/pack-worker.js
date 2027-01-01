import { packRects } from './atlas.js';

// packing thousands of sprites can take a while, doing it here keeps the page responsive
self.onmessage = ({ data }) => {
    const { id, rects, settings } = data;
    try {
        self.postMessage({ id, pages: packRects(rects, settings) });
    } catch (error) {
        self.postMessage({ id, error: error.message });
    }
};
