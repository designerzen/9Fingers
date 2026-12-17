/*

Convert an image to svg and optimise it

// https://github.com/jankovicsandras/imagetracerjs

*/

import potrace from 'potrace';
import SVGO from "svgo";

//import Primitive from './primitive';
import { loadAndConvertImageToPrimitiveSVG } from "./primitive";
import { loadAndConvertImageToOutlineSVG } from "./potrace";
import { loadAndConvertImageToTracedSVG } from "./image-tracer";
import { loadAndConvertImageToTriangulatedSVG } from "./polyserver";

export const STYLE_PRIMITIVE = "primitive";
export const STYLE_OUTLINE = "potrace";
export const STYLE_TRACED = "imageTracer";
export const STYLE_TRIANGULATE = "polyserver";

export const defaultOptions = {

}

// adapter for all types!
// .then(
// svg => {
//     console.log("conversion of svg to primitive svg complete!");
//     console.log(svg);
//     fs.writeFileSync('./primitive.svg', svg);
// }).catch (error => {
//     console.error(error);
// });
export const loadAndConvertImageToSVG = (image, type = STYLE_OUTLINE, options = defaultOptions ) =>{

    const file = "./output/" + image;
    console.log("loadAndConvertImageToSVG", file, type);

    switch (type) {
      case STYLE_TRIANGULATE:
        return loadAndConvertImageToTriangulatedSVG(file, options.polyserver)

      case STYLE_OUTLINE:
        return loadAndConvertImageToOutlineSVG(file, options.potrace);

      case STYLE_TRACED:
        return loadAndConvertImageToTracedSVG(file, options.imageTracer);

      // Converts a single image into a Primitives.js SVG
      case STYLE_PRIMITIVE:
      default:
        return loadAndConvertImageToPrimitiveSVG(file, options.primitive);
    }

}



// trace the images into svgs
// https://github.com/tooolbox/node-potrace#parameters
export const convertImageToSVG = (image, options) => {

    return new Promise( (resolve,reject) => {

        potrace.trace(image, options, (err, svg) => {
          if (err) {
            reject(err);
          } else {

            const optimise = false;
            if (optimise)
            {
                // should we optimise?
                optimiseSVG(svg)
                    .then(optimised => {
                        //console.log(optimised);

                        // {
                        //     // optimized SVG data string
                        //     data: '<svg width="10" height="20">test</svg>'
                        //     // additional info such as width/height
                        //     info: {
                        //         width: '10',
                        //         height: '20'
                        //     }
                        // }
                        // const data = extrapolatePaths(svg);
                        // fs.writeFileSync(output, svg);
                        resolve(optimised.data);
                    })
                    .catch(error => {
                        reject(error);
                    });
            }else{
                resolve(svg);
            }
           
          }
        });
    })
}



// optimise the svgs - try and give each a similar amount of points
// optimiseSVG(svg)
//     .then(optimised => {
//         //console.log(optimised);

//         // {
//         //     // optimized SVG data string
//         //     data: '<svg width="10" height="20">test</svg>'
//         //     // additional info such as width/height
//         //     info: {
//         //         width: '10',
//         //         height: '20'
//         //     }
//         // }
//         // const data = extrapolatePaths(svg);
//         // fs.writeFileSync(output, svg);
//         resolve(optimised.data);
//     })
//     .catch(error => {
//         reject(error);
//     });
export const optimiseSVG = (svg) => {
    // SVGO!
    const svgo = new SVGO({
        plugins: [{
            cleanupAttrs: true,
        }, {
            removeDoctype: true,
        }, {
            removeXMLProcInst: true,
        }, {
            removeComments: true,
        }, {
            removeMetadata: true,
        }, {
            removeTitle: true,
        }, {
            removeDesc: true,
        }, {
            removeUselessDefs: true,
        }, {
            removeEditorsNSData: true,
        }, {
            removeEmptyAttrs: true,
        }, {
            removeHiddenElems: true,
        }, {
            removeEmptyText: true,
        }, {
            removeEmptyContainers: true,
        }, {
            removeViewBox: false,
        }, {
            cleanupEnableBackground: true,
        }, {
            convertStyleToAttrs: true,
        }, {
            convertColors: true,
        }, {
            convertPathData: true,
        }, {
            convertTransform: true,
        }, {
            removeUnknownsAndDefaults: true,
        }, {
            removeNonInheritableGroupAttrs: true,
        }, {
            removeUselessStrokeAndFill: true,
        }, {
            removeUnusedNS: true,
        }, {
            cleanupIDs: true,
        }, {
            cleanupNumericValues: true,
        }, {
            moveElemsAttrsToGroup: true,
        }, {
            moveGroupAttrsToElems: true,
        }, {
            collapseGroups: true,
        }, {
            removeRasterImages: false,
        }, {
            mergePaths: true,
        }, {
            convertShapeToPath: true,
        }, {
            sortAttrs: true,
        }, {
            removeDimensions: true,
        }, {
            removeAttrs: { attrs: '(stroke|fill)' },
        }]
    });
    // , { path: filepath }
    return svgo.optimize(svg);
}

// Take an SVG file then grab all of the data in the paths attributes.
// Some files have many, we need them *all*
export const extrapolatePaths = svg => {
    const regex = /<path\b([\s\S]*?)\/>/g;
    return svg.match(regex);
};