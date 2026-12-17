/*

This Class simply allows you to download any movie file
from the internet to the input/ folder

*/

// optional!
// download video from youtube, or use youtube URL as input...


import ytdl from "ytdl-core";
import fs from 'fs';
import sanitize from "sanitize-filename";
import { resolve } from "dns";


// Finished the export of the youtube film!
const onFinishedExport = () => {

}

const convertStreamToGif = (
  stream,
  options = {
    size: 600,
    fps: 1,
    beginTime: 0,
    duration:6,
  }
) => {
  return new Promise((resolve,reject)=>{
    ffmpeg(stream)
      .noAudio()
      .videoCodec("gif")
      .format("gif")
      .size(options.size)
      .fps(options.fps)
      .setStartTime(options.begin)
      .duration(options.duration)
      .on("progress", progress => console.log(progress + "%"))
      .on("error", error => reject(error))
      .on("end", () => resolve(filename))
      .save(filename);
  })
  
};

// When the meta is ready, we can start converting the stream
const onMetaReady = (meta, stream, options = {
  gif: false
}) => {
  const title = meta.title;
};


/*
ytdl(url, options)

Attempts to download a video from the given url. Returns a readable stream. options can have the following keys

    quality - Video quality to download. Can be an itag value value, a list of itag values, or highest/lowest/highestaudio/highestvideo. highestaudio/highestvideo both prefer audio/video only respectively. Defaults to highest.
    filter - Can be audioandvideo to filter formats that contain both video and audio, video to filter for formats that contain video, videoonly for formats that contain video and no additional audio track. Can also be audio or audioonly. You can give a filtering function that gets called with each format available. Used to decide what format to download. This function is given the format object as its first argument, and should return true if the format is preferable.
    format - This can be a specific format object returned from getInfo. This is primarily used to download specific video or audio streams. Note: Supplying this option will ignore the filter and quality options since the format is explicitly provided.
    range - A byte range in the form {start: INT, end: INT} that specifies part of the file to download. ie {start: 10355705, end: 12452856}. Note: this downloads a portion of the file, and not a separately spliced video.
    begin - What time to begin downloading the video, supports formats 00:00:00.000, or 0ms, 0s, 0m, 0h, or number of milliseconds. Example: 1:30, 05:10.123, 10m30s. This option may not work on super short (less than 30s) videos, and has to be at or above 6s, see #129. It may also not work for some formats, see #219.
    requestOptions - Anything to merge into the request options which miniget is called with, such as headers.
    highWaterMark - How much of the video download to buffer into memory. See node's docs for more.
    retries - The number of retries ytdl is allowed to do before terminating the stream with an error. The default is set to 5.
    lang - The 2 character symbol of a language. Is by default set to "en".

*/
export const downloadYouTube = (url, saveFilename = "video.flv", options = {
  gif:false,
  original:true,
  size: 600,
  fps: 1,
  begin: 0,
  duration: 6,
  retries:3,
  lang:"en"
}) => {
  return new Promise((resolve, reject) => {

    const stream = ytdl(url, options);
    const safeTitle = sanitize(saveFilename).replace(/ /g, "_");

    if (options.original){
      stream.pipe(fs.createWriteStream(safeTitle));
    }
    stream.on("info", meta => {

      onMetaReady(meta, stream, options);

      if (options.gif)
      {
        // ready to ciphon off this data...
        const filename = safeTitle+ '.gif';
        convertStreamToGif(stream, filename).then((f)=>{

          resolve({ meta, stream });

        }).catch(
          error=>reject(error)
        );

      }else{
        // ready to ciphon off this data...
        resolve({ meta, stream });
      }
    });
  });
};
