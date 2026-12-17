import jsdom from "jsdom";
import Canvass from "canvas-prebuilt";
//import Canvass from "canvas-prebuilt-fork";

const { JSDOM } = jsdom;
const dom = new JSDOM(`<!DOCTYPE html>`);

export const Image = Canvass.Image;
export const { document } = dom.window;

export const Canvas = Canvass;

