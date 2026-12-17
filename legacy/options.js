const dimensions = {
    width:256,
    height:256
}

dimensions.asString = dimensions.width + 'x' + dimensions.height;

// provide your own object and we overwrite one...
// const settings = Object.assign( {}, defaultOptions, options )
export const defaultOptions = {
    dimensions,
    input: {
        movie: "./input/",
        // 1 is 1 frame per second,
        // 0.25 is 1 frame every 4 seconds etc
        frameRate: 1
    },
    output: {
        name: {
            prefix: "output-"
        },
        images: "./output/images/",
        vectors: "./output/vectors/",
        data: "./output/data/"
    },
    ffmpeg:{
        
        // Will take screens at 20%, 40%, 60% and 80% of the video
        count:300,
        folder: './output/images/',
        size: dimensions.asString,

        // '%s': offset in seconds
        // '%w': screenshot width
        // '%h': screenshot height
        // '%r': screenshot resolution(same as '%wx%h')
        // '%f': input filename
        // '%b': input basename(filename w / o extension)
        // '%i': index of screenshot in timemark array(can be zero- padded by using it like % 000i)
        filename:'%000i'
    },
    potrace: {
        background: "transparent",
        color: "currentColor",
        threshold: 120,
        steps: 5,   // 3
        // FILL_DOMINANT - most frequent color in range (used by default),
        // FILL_MEAN - arithmetic mean (average),
        // FILL_MEDIAN - median color,
        // FILL_SPREAD - ignores color information of the image and just spreads colors
        // equally in range 0..<threshold> (or <threshold>..255 if blackOnWhite is set to false),
        //fillStrategy: potrace.Posterizer.FILL_MEAN
    },
    primitive:{
        steps: 50,
        shapes: 200,
        mutations: 100,
        alpha: 0.5,
        mutateAlpha: true,
        scale: 1,
        // Computation size: 256 pixels (smaller is faster)
        computeSize: dimensions.width,
        //  Viewing size:
        viewSize: dimensions.width,
        width: dimensions.width,
        height: dimensions.height
    },
    imageTracer:{
        filter: 'posterized2'
    },
    polyserver:{
        cutoff : 5000,
        threshold : 40
    },
    sharp:{
        dimensions,
        crop: {
             left: 0, 
             top: 0, 
             width: dimensions.width, 
             height: dimensions.height 
        } 
    },
    server:{
        api:'http://localhost:3000'
    }
};
