// https://github.com/fogleman/primitive/
import CanvasWrapper from "../libs/primitive/canvas.js";
import Optimizer from "../libs/primitive/optimizer.js";
import { Triangle, Rectangle, Ellipse, Smiley } from "../libs/primitive/shape.js";

import { resolve } from "dns";
import xmlserializer from "xmlserializer";

export const defaultPrimitiveOptions = {
    // Add 50 geometric shapes (large number: better results, slower)
    steps: 50,
    // Start every iteration with 200 random shapes (larger number: more precise results, slower)
    shapes: 200,
    //Stop shape optimization after 30 failures (larger number: more precise results, slower)
    mutations: 100,
    // Starting opacity: 0.5
    alpha: 0.5,
    // Adjust opacity automatically
    mutateAlpha:true,
    shapeTypes:[
        Triangle, Rectangle, Ellipse
        // Triangle, Rectangle
        // Triangle
    ],
    fill:'auto',
    scale: 1,
    width: 256,
    height: 256,
    // Computation size: 256 pixels (smaller is faster)
    computeSize:256,
    //  Viewing size:
    viewSize:256
};

// Load and Convert
export const loadAndConvertImageToSVG = (url, options = defaultPrimitiveOptions) =>{

    let cfg = Object.assign({}, defaultPrimitiveOptions, options );
    return new Promise( (resolve,reject)=>{
        
        CanvasWrapper.original(url, cfg)
            .then(original => convert(original, cfg) )
            //.then( svg => {console.log(svg); return svg } )
            .then( svg => resolve(svg) )
            .catch( error => reject(error) );
    })
}

export const loadAndConvertImageToPrimitiveSVG = loadAndConvertImageToSVG;


// Convert
export const convert = (original, cfg) => {
  let steps;

console.log("Primitive:convert", cfg);

  return new Promise((resolve, reject) => {
    // create our instance with
    const optimizer = new Optimizer(original, cfg);
    steps = 0;

    let cfg2 = Object.assign({}, cfg, {
      width: cfg.scale * cfg.width,
      height: cfg.scale * cfg.height
    });
    let result = CanvasWrapper.empty(cfg2, false);
    result.ctx.scale(cfg.scale, cfg.scale);
    //nodes.raster.appendChild(result.node);

    let svg = CanvasWrapper.empty(cfg, true);
    svg.setAttribute("width", cfg2.width);
    svg.setAttribute("height", cfg2.height);
    //nodes.vector.appendChild(svg);

    //const serializer = new XMLSerializer();

    optimizer.onStep = step => {
      if (step) {
        result.drawStep(step);
        svg.appendChild(step.toSVG());
        let percent = (100 * (1 - step.distance)).toFixed(2);
        //nodes.vectorText.value = serializer.serializeToString(svg);
        //nodes.vectorText.value = xmlserializer.serializeToString(svg)
        let progress = `(${++steps} of ${cfg.steps}, ${percent}% similar)`;
        console.log(progress);
      } else {
        
      }
    };

    optimizer.onComplete = () => {
        const serialised = xmlserializer.serializeToString(svg);
        //console.log(serialised,svg);
        resolve(serialised);
    }
    optimizer.start();
  });
};
