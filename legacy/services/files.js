
import fs from "fs"
import { reject } from "when";

export const save = (location,data) => {
    return new Promise((resolve, reject) => {
        fs.writeFile(location, data, (err, result)=>{
            if (err)
            {
                reject(err);
            }else{
                resolve(result);
            }
        })
    })
}

export const listDir = (dir = "./output/images/") => {
    
    return new Promise( (resolve,reject)=>{

        // fetch the fs
        fs.readdir(dir, (err, filenames) => {
            if (err) {
                reject(err)

            } else {

                const files = []
                filenames.forEach((filename, index) => {
                    //   fs.readFile(dirname + filename, 'utf-8', function(err, content) {
                    //     if (err) {
                    //       return;
                    //     }
                    //     onFileContent(filename, content);
                    //   });
                    files.push(filename)
                })
                resolve(files)

            }

        })


    })
    
}