import ImageTracer from "../libs/imagetracer/imagetracer_v1.2.4.js";

export const loadAndConvertImageToTracedSVG = (image, options) => { 

    console.log("loadAndConvertImageToTracedSVG", image, options);
// Loading an image, tracing with the 'posterized2' option preset, and appending the SVG to an element with id="svgcontainer"
    return new Promise( 
        (resolve,reject)=>{
            
            try{

                ImageTracer.imageToSVG(
                    image,
                    /* callback function to run on SVG string result */
                    (svgstr) => { 
                        console.log(svgstr);
                        //ImageTracer.appendSVGString(svgstr, 'svgcontainer'); 
                        resolve(svgstr);

                    }, 
                    /* Option preset */
                    options.filter 
                );

            }catch(error){

                reject(error);
            }
        }
    )
}