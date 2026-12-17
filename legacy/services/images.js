/*

All things related to images, resizing, cropping...

*/

import sharp from 'sharp';
import { resolve } from 'url';
import { Image, document, Canvas } from "../libs/dom.js";

export const loadImageData = (url) => {
    console.log("loadImageData", url);

    return new Promise((resolve, reject) => {

        const img = new Image();
        //console.log("Vectorizer:loadingPixels", Image, img);


        img.onload = e => {
            const w = img.naturalWidth || img.width;
            const h = img.naturalHeight || img.height;

            const canvas = new Canvas(w, h);
            const ctx = canvas.getContext("2d");

            // doesn't work!?
            ctx.drawImage(img, 0, 0, w, h);

            // now we get the data out too
            const pixels = ctx.createImageData(w, h).data;

            console.log("Image loaded, changing config", w, h, img, canvas, ctx);

            resolve({ w, h, pixels });
        }
        img.onerror = e => {
            console.error(e);
            console.error("The image URL cannot be loaded. Does the server support CORS?");
            reject(false);
        }

        img.crossOrigin = true;
        img.src = url;
        console.log("loading", img.src)
    })

}
export const improveImage = (
    image, 
    output, 
    dimensions = { width: 256, height: 256 }, 
    crop = { left: 0, top: 0, width: 256, height:256 } 
) =>{
    return new Promise( (resolve,reject)=>{
        sharp(image)
            .extract(crop)
            .resize(dimensions.width, dimensions.height)
            .toFile(output, (err, info) => {
                // Extract a region, resize, then extract from the resized image
                if (err){
                    reject(err);
                }else{
                    resolve(info);
                }
            });
    })
    
}

