import { resolve } from "when";

/*

Converts a video to images
ffmpeg('/path/to/video.avi')
  .on('filenames', function(filenames) {
    console.log('Will generate ' + filenames.join(', '))
  })
  .on('end', function() {
    console.log('Screenshots taken');
  })
  .screenshots({
    // Will take screens at 20%, 40%, 60% and 80% of the video
    count: 4,
    folder: '/path/to/output'
  });

ffmpeg('/path/to/video.avi')
  .screenshots({
    timestamps: [30.5, '50%', '01:10.123'],
    filename: 'thumbnail-at-%s-seconds.png',
    folder: '/path/to/output',
    size: '320x240'
  });
*/

// const ffmpeg = require("ffmpeg");
// const fs = require("fs");
import ffmpeg from 'fluent-ffmpeg';

// create a series of timestamps between a and b...
// with a frame rate that dictates how many frames per second
// we are going to fraction it down by
export const generateTimeStamps = (startTime=0, endTime=1, fps=1 )=>{
    const times = [];
    const fraction = 1 / fps;
    // 
    for (let t=startTime; t<endTime; ++t)
    {
        // at 1 frame per second...
        if (fps ===1)
        {
            time.push(t);
        }else{
            // we have to loop again...
            
            for (let i = 0; i < 1; i += fraction)
            {
                const division = t + i;
                time.push(division);
            }
        }
        
    }
    return times;
}

// convert an mp4 to a series of images...
export const convertVideoToImages = (video, options = {
    // Will take screens at 20%, 40%, 60% and 80% of the video
    count: 4,
    folder: '/path/to/output'
} ) => {

    console.log("converting " + video + " to " + options.folder);
    const output = [];
    return new Promise((resolve,reject)=>{
        ffmpeg(video)
            .on('filenames', (filenames)=> {
                output.push(...filenames);
                console.log('Will generate ' + filenames.join(', '))
            })
            .on('end', () =>{
                console.log('Screenshots taken');
                resolve(output);
            })
            .screenshots(options);
    });
   
}
/*
export const convertVideoToImages = (options, completeCallback) => {

    return new Promise( (resolve,reject)=>{

        try {

            const ffmpegOptions = {

                frame_rate: options.input.frameRate,
                number: 5,
                file_name: 'frame_%t_%s'

            }
            const process = new ffmpeg(options.input.movie);

            process.then(video => {

                // Callback mode
                video.fnExtractFrameToJPG(options.output.images, ffmpegOptions, (error, files) => {

                    if (error) {
                        console.log('failed: ', error);
                    } else {
                        console.log("Frames: " + files);
                        // do the next bit!
                        //completeCallback && completeCallback(files);
                        resolve(files);
                    }

                });

            }, (err) => {
                console.log('Error: ' + err);
                reject(err);
            });

        } catch (e) {
            console.log(e.code);
            console.log(e.msg);
            reject(e.code+e.msg);
        }
    })
  
}

*/