/*

https://github.com/possan/polyserver
https://github.com/possan/polyserver


{
    width: 200,
    height: 200,
    tris: [
        { x0: 0, y0: 0, x1: 100, y1: 0, x2: 100, y1: 100, r: 255, g: 0, b: 255 },
        ...
    ]
}
<svg width="${width}" height="${height}">

`<path d="M${x0},${y0} L${x1},$[y1} L${x2},${y2} Z" fill="rgb(${r},${g},${b})">`

</svg>
*/
import Vectorizer from '../libs/polyserver/vectorizer'


const constructSVG = (data, width, height) => {
    //<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" clip-path="url(#clip)" width="256" height="256"><defs></defs>
    let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect x="0" y="0" width="${width}" height="${height}" fill="rgb(0, 0, 0)"/>`;
    // loop thrgough the triangles...
    data.forEach(triangle => {
        const {x0,y0,x1,y1,x2,y2,r,g,b} = triangle;
        svg += `<path d="M${x0},${y0} L${x1},${y1} L${x2},${y2} Z" fill="rgb(${r},${g},${b})" />`;
    });
    svg += `</svg>`;
    return svg;
}

export const loadAndConvertImageToTriangulatedSVG = (image, options) => {
   
    // console.error("loadAndConvertImageToTriangulatedSVG", image);
    // return loadImageData(image).then( 
    //     ({w,h,pixels}) =>{
    //         console.error('loadImageData',w,h,pixels)
    //     }
    // ).catch(e=>{
    //     console.error('loadImageData error:',e)
    // })

    return new Promise( (resolve, reject) => {
        const v = new Vectorizer();
        v.url = image;

        v.cutoff = options.cutoff || 5000;
        v.threshold = options.threshold || 40;

        v.go(() => {
        if (v.error) {
            reject(v.error);
        } else {
            const svg = constructSVG(v.tris,v.width,v.height);
            resolve(svg);
            // resolve({
                
            //     cutoff: v.cutoff,
            //     width: v.width,
            //     height: v.height,
            //     tris: v.tris
            // });
        }
        });
    });
};
