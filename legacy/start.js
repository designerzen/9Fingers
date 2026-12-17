


import fs from 'fs';

// Backend
import app from './api/app';
// navigate to first page :)
//app.listen(3000);

import { router } from './api/router';

import { defaultOptions} from './options';

import { downloadYouTube} from './services/download';
import { convertVideoToImages, generateTimeStamps } from "./services/video";
import { convertImageToSVG } from "./services/svg";
import { improveImage } from "./services/images";

import { loadAndConvertImageToSVG } from "./services/primitive";

// create a base SVG that morphs between the data points

// requestAnimationFrame gets the paths points from the svg...
// then over a loop we tween the existing points to the new locations
// and add any new ones (otherwise we just position all end ones at the
// same position to give the illusion of motion)

/*
<svg id="svg" version="1.1" width="1130" height="867" xmlns="http://www.w3.org/2000/svg">
    <path d="M559.500 69.108 C 552.657 69.974,547.849 72.165,542.037 77.066 C 534.138 83.726,533.724 85.827,532.523 125.254 L 532.012 142.008 535.464 145.829 C 537.363 147.930,539.375 150.856,539.935 152.329 C 541.516 156.486,542.331 170.156,541.175 173.113 C 539.768 176.712,529.049 181.000,521.457 181.000 C 514.752 181.000,509.653 182.996,505.000 187.442 C 503.075 189.282,498.350 192.800,494.500 195.261 C 486.476 200.389,484.675 202.208,479.412 210.500 C 474.276 218.589,473.656 225.385,477.322 233.392 C 480.196 239.669,480.634 242.185,482.043 260.500 C 482.594 267.650,483.654 278.535,484.399 284.690 C 485.906 297.130,487.276 300.096,497.642 313.352 C 503.364 320.671,504.080 323.553,502.021 331.000 C 501.489 332.925,500.613 337.425,500.075 341.000 C 499.536 344.575,498.636 350.200,498.074 353.500 C 497.512 356.800,496.818 367.720,496.532 377.766 C 495.964 397.711,495.225 400.746,487.929 413.121 C 482.337 422.604,474.000 439.919,474.000 442.049 C 474.000 445.466,475.901 448.000,478.464 448.000 C 481.249 448.000,484.007 450.409,483.983 452.821 C 483.973 453.745,483.049 457.875,481.930 462.000 C 480.810 466.125,479.287 472.200,478.545 475.500 C 477.804 478.800,476.487 483.300,475.618 485.500 C 474.750 487.700,472.898 494.225,471.502 500.000 C 469.120 509.860,468.095 515.299,464.435 537.500 C 463.619 542.450,462.552 556.850,462.063 569.500 C 461.575 582.150,460.882 593.658,460.524 595.072 C 459.678 598.412,462.132 615.715,466.045 634.000 C 467.752 641.975,470.479 655.250,472.105 663.500 C 473.732 671.750,476.448 685.475,478.141 694.000 C 481.701 711.927,481.703 721.400,478.149 729.000 C 475.536 734.586,475.298 743.733,477.646 748.300 C 478.551 750.060,481.245 753.679,483.632 756.343 C 486.124 759.124,488.444 762.957,489.080 765.343 C 489.688 767.629,490.874 770.271,491.714 771.213 C 493.109 772.775,493.502 772.792,496.193 771.400 C 498.492 770.211,499.459 770.136,500.572 771.060 C 502.307 772.500,502.363 775.888,500.826 786.518 C 499.495 795.720,500.395 802.399,504.138 811.100 C 507.048 817.863,509.773 819.000,523.067 819.000 C 543.813 819.000,547.990 812.071,540.928 789.373 C 538.571 781.796,537.999 778.453,538.466 775.000 C 538.801 772.525,539.512 766.900,540.047 762.500 C 541.813 747.968,542.193 747.631,551.391 752.428 C 559.827 756.827,562.513 761.194,562.458 770.424 C 562.410 778.700,560.515 792.413,558.451 799.432 C 557.653 802.144,556.976 807.094,556.947 810.432 C 556.897 816.232,555.699 823.866,552.912 836.144 C 551.780 841.134,551.826 842.086,553.313 844.355 C 556.088 848.590,561.786 849.573,572.875 847.730 C 588.435 845.144,598.836 838.576,605.184 827.328 C 606.871 824.338,609.941 820.534,612.005 818.875 C 614.070 817.216,616.965 813.753,618.440 811.180 C 619.914 808.606,622.189 805.015,623.494 803.200 C 626.136 799.528,627.614 791.072,626.501 786.003 C 626.114 784.241,626.373 776.794,627.077 769.454 L 628.358 756.110 624.566 741.305 C 622.480 733.162,620.347 724.250,619.824 721.500 C 619.302 718.750,617.562 712.362,615.959 707.305 C 612.880 697.596,610.189 684.672,607.462 666.500 C 605.016 650.199,600.344 631.359,596.939 624.070 C 594.882 619.665,592.056 615.878,587.968 612.048 C 582.997 607.390,582.000 605.901,582.000 603.134 C 582.000 596.858,587.849 580.718,593.842 570.458 C 604.128 552.849,610.853 540.625,613.077 535.500 C 614.270 532.750,616.122 528.544,617.193 526.153 C 618.263 523.762,620.015 516.562,621.086 510.153 C 623.252 497.193,625.554 489.664,630.305 480.000 L 633.500 473.500 638.500 472.986 C 642.449 472.580,644.634 471.573,648.897 468.191 C 651.865 465.836,655.015 464.055,655.897 464.232 C 657.576 464.570,657.587 464.847,656.366 476.348 C 655.803 481.651,655.916 482.163,657.575 481.843 C 658.582 481.649,660.896 479.468,662.718 476.995 C 670.500 466.435,676.201 459.900,677.310 460.268 C 678.092 460.527,678.598 463.947,678.785 470.238 C 679.277 486.756,683.826 484.821,688.046 466.298 C 689.537 459.755,692.281 452.646,697.331 442.244 C 701.274 434.123,705.027 426.011,705.671 424.218 C 706.563 421.734,707.993 420.453,711.671 418.842 C 718.960 415.650,721.175 413.771,727.659 405.285 C 734.817 395.915,737.861 390.382,742.393 378.500 C 746.652 367.332,748.508 358.286,750.053 341.168 C 751.380 326.461,750.967 320.119,748.151 311.949 C 746.430 306.959,737.599 290.387,728.728 275.500 C 726.762 272.200,723.569 266.800,721.633 263.500 C 719.696 260.200,714.507 252.550,710.100 246.500 C 705.693 240.450,700.155 232.810,697.794 229.521 C 686.966 214.445,674.878 203.012,663.864 197.431 C 661.299 196.131,657.151 193.294,654.646 191.127 C 651.533 188.432,648.488 186.841,645.018 186.097 C 642.226 185.499,635.568 183.046,630.221 180.647 C 624.874 178.248,618.475 175.547,616.000 174.645 C 609.923 172.431,605.423 169.576,603.581 166.765 C 602.742 165.483,601.755 161.218,601.390 157.288 C 600.730 150.187,600.750 150.109,604.451 145.066 C 606.500 142.275,608.549 140.221,609.004 140.503 C 610.506 141.431,614.817 139.153,615.473 137.084 C 616.192 134.821,613.467 128.495,609.408 123.000 C 607.158 119.955,606.901 118.850,607.433 114.500 C 608.782 103.462,609.218 95.007,608.572 92.429 C 607.711 89.001,596.653 77.384,591.970 74.989 C 583.332 70.572,568.773 67.935,559.500 69.108 M678.013 302.655 C 681.031 304.664,685.402 308.039,687.728 310.155 C 690.053 312.270,692.888 314.000,694.027 314.000 C 696.878 314.000,701.626 316.584,702.379 318.545 C 703.259 320.838,703.071 330.761,702.058 335.500 C 701.588 337.700,700.259 343.325,699.105 348.000 C 697.950 352.675,696.082 360.844,694.953 366.154 C 693.586 372.582,691.935 377.264,690.012 380.169 C 687.537 383.905,684.883 391.770,682.596 402.151 C 681.629 406.539,673.740 415.248,667.889 418.387 C 664.929 419.975,661.028 422.402,659.220 423.781 C 656.005 426.234,655.947 426.412,656.579 431.999 C 657.437 439.581,656.600 441.159,647.365 449.355 C 639.518 456.319,637.757 451.182,641.638 432.651 C 643.038 425.968,645.469 417.553,647.040 413.951 C 649.692 407.869,649.855 406.763,649.326 398.451 C 648.909 391.911,649.313 385.998,650.825 376.500 C 651.963 369.350,653.172 358.775,653.510 353.000 C 654.266 340.104,655.339 335.039,659.522 324.619 C 661.314 320.154,663.331 313.800,664.004 310.500 C 666.562 297.960,668.954 296.621,678.013 302.655 M538.870 667.341 C 539.940 670.178,542.867 677.020,545.374 682.543 C 547.881 688.067,550.437 695.042,551.054 698.043 C 552.610 705.616,557.992 723.959,559.578 727.094 C 560.299 728.520,561.187 731.927,561.550 734.666 C 562.140 739.111,561.931 739.957,559.603 742.572 C 557.198 745.272,556.892 745.367,555.665 743.788 C 554.934 742.847,553.779 739.589,553.098 736.548 C 552.054 731.881,551.155 730.442,547.328 727.306 C 541.952 722.900,541.523 721.915,539.497 709.325 C 538.142 700.905,537.476 699.066,534.434 695.354 C 530.067 690.025,528.386 686.043,527.507 678.945 C 526.660 672.110,528.250 665.659,531.612 662.298 C 534.729 659.180,536.169 660.180,538.870 667.341 " stroke="none" fill="black" fill-rule="evenodd">
    </path>
</svg>
*/


// go!
const convert = () => {

    convertVideoToImages( frames => {

        console.log('conversion of movie to images complete');
        
        const nameOptions = options.output.name;
        const pathData = {};

        // now convert those pngs into svgs!
        frames.forEach((frame, index) => {

            
            const name = nameOptions.prefix + index;
            const input = frame;
            const output = './' + name + '.svg';

            convertImageToSVG(input, potraceOptions).then(

                // success so let us save our svg to disk
                svg => {
                    // extract data...
                    const paths = '';

                    // write out original svg file
                    fs.writeFileSync(output, svg);

                    // add the paths to the JSON...
                    pathData[name] = paths;
                }

        ).catch(error => {

        });

        // pause a little or service worker?
        });

        // pathData

        // ok now we have our SVGs!
        console.log("conversion of images to svgs complete", pathData);
        // let's extrapolate each 
    });

}


// navigate to first page :)
//app.listen(3000);


const id = "https://www.youtube.com/watch?v=n4M7e79XTYk";
const output = './output/test.mp4';
const options = Object.assign( {}, defaultOptions, {

} );

// // Converts a single image into a Primitives SVG
// loadAndConvertImageToSVG("./output/images/0022.png", options.primitive).then(
//     svg => {
//         console.log("conversion of svg to primitive svg complete!");
//         console.log(svg);
//         fs.writeFileSync('./primitive.svg', svg);
//     }
// ).catch( error =>{
//     console.error(error);
// });


// Simply downloads a YouTube video and converts it to a series
// of images

/*
downloadYouTube(id,output,options).then(
    ({stream,meta})=>{
        console.log('Video downloaded', { stream, meta });
        // output is the saved file remember
    }
);




const startTime = 2;
const endTime = 5;
const timestamps = generateTimeStamps(startTime,endTime, 12);


// chained together... dl yt, convert to png, convert to svg,
downloadYouTube(id,output,options).then(

    ({stream,meta})=>{
        console.log('Video downloaded', { stream, meta });

        // output is the saved file remember
        const video = output;

        // video has downloaded into memory...
        // and is stored on disk
        // so now let's convert it into thumbnails
        return convertVideoToImages(video, defaultOptions.ffmpeg)
    }

).then( images => {
     
    // regular images
    // optimise
    const nameOptions = options.output.name;
    const loaders = [];

    images.forEach( (image,index)=>{
        // each thumbnail

        // const loader = improveImage(image, optimised, optimisedOptions.dimensions, optimisedOptions.crop )
        // loaders.push(loader);
    })

    return Promise.all(...loaders);

}).then( images =>{

    // optimised images...
    // convert to svg...
    const loaders = [];

    images.forEach( (image,index)=>{
        // each thumbnail

        // const loader = improveImage(file, option.sharp, optimisedOptions.dimensions, optimisedOptions.crop )
        // loaders.push(loader);
    })

    return Promise.all(...loaders);

}).then( images => {

    // using potrace...
    const usePotrace = true;
    if (usePotrace)
    {
        return convertImageToSVG(location, options.potrace);
    }else{
        return loadAndConvertImageToSVG(location, options.primitive);
    }

}).then( svgs => {

    // optimise svgs!

}).then( svgs => {

    // now save as many as we can be arsed...
     // write out original svg file
     svgs.forEach( svg => {
        fs.writeFileSync(output, svg);
        // add the paths to the JSON...
        // pathData[name] = paths;
     })

}).catch( error =>{
    
    console.error(error);
    
});

*/

/*

// Convert a YouTube video to a local video file, convert a certain amount of
// frames to snapshots and then convert them into SVGs using a variety of techniques
const video = defaultOptions.input.movie + 'test.mp4';

convertVideoToImages(video, defaultOptions.ffmpeg).then((files) => {

    console.log('Completed converting video to ' + files.length +' images');

    const nameOptions = options.output.name;
    const pathData = {};
        
    files.forEach( (file,index)=>{

        const name = nameOptions.prefix + index;
        const output = './output/vectors/' + name + ".svg";

        const location = defaultOptions.output.images + file;
        const optimised = './output/images/optimised/';
        const optimisedLocation = optimised + file;
        console.log("Optimising image " + location + "  to", optimised);

        const optimisedOptions = defaultOptions.sharp;

        //improveImage(location, optimised, optimisedOptions.dimensions, optimisedOptions.crop ).then((info)=>{

            console.log("Converting " + optimisedLocation + "  to svg", output);
            convertImageToSVG(location, defaultOptions.potrace).then(// success so let us save our svg to disk
            //convertImageToSVG(optimisedLocation, defaultOptions.potrace).then(// success so let us save our svg to disk
                svg => {
                    // extract data...
                    const paths = "";
                    console.log("Saving optimised SVG ", svg, "to", output);
                    // write out original svg file
                    fs.writeFileSync(output, svg);

                    // add the paths to the JSON...
                    pathData[name] = paths;
                }
            );

        // }).catch(error => {
        //     console.error("Couldn't resize",error);   
        // });       

    })
});

*/