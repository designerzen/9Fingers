var fs = require('fs');
//var apngCanvasParser = require('apng-canvas-parser');
// var restler = require('restler');
// var jpeg = require('jpeg-js');
var Delaunay = require('./delaunay');

import { Image, document, Canvas } from "../dom.js";

function Vectorizer() {
	this.url = '';
	this.cutoff = 5000;
	this.threshold = 30;
	this.tris = [];
	this.points = []; // X,Y
	this.pixels = []; // RGBA
	this.graypixels = []; // XXXA
	this.width = 0;
	this.height = 0;
	this.error = undefined;
}


function shuffle(o){
    for(var j, x, i = o.length; i; j = Math.floor(Math.random() * i), x = o[--i], o[i] = o[j], o[j] = x);
    return o;
}
/*

// https://github.com/eugeneware/jpeg-js/blob/master/lib/decoder.js
function copyToImageData(imageData) {
	var width = imageData.width, height = imageData.height;
	var imageDataArray = imageData.data;

	var data = this.getData(width, height);
	var i = 0, j = 0, x, y;
	var Y, K, C, M, R, G, B;
	switch (this.components.length) {
		case 1:
			for (y = 0; y < height; y++) {
				for (x = 0; x < width; x++) {
					Y = data[i++];

					imageDataArray[j++] = Y;
					imageDataArray[j++] = Y;
					imageDataArray[j++] = Y;
					imageDataArray[j++] = 255;
				}
			}
			break;
		case 3:
			for (y = 0; y < height; y++) {
				for (x = 0; x < width; x++) {
					R = data[i++];
					G = data[i++];
					B = data[i++];

					imageDataArray[j++] = R;
					imageDataArray[j++] = G;
					imageDataArray[j++] = B;
					imageDataArray[j++] = 255;
				}
			}
			break;
		case 4:
			for (y = 0; y < height; y++) {
				for (x = 0; x < width; x++) {
					C = data[i++];
					M = data[i++];
					Y = data[i++];
					K = data[i++];

					R = 255 - clampTo8bit(C * (1 - K / 255) + K);
					G = 255 - clampTo8bit(M * (1 - K / 255) + K);
					B = 255 - clampTo8bit(Y * (1 - K / 255) + K);

					imageDataArray[j++] = R;
					imageDataArray[j++] = G;
					imageDataArray[j++] = B;
					imageDataArray[j++] = 255;
				}
			}
			break;
		default:
			throw 'Unsupported color mode';
	}
}
  
*/

Vectorizer.prototype.go = function(callback) {
	var _this = this;
	_this.loadPixels(function(ok1) {
		if (!ok1) {
			_this.error = 'Failed to load image';
			callback(false);
			return;
		}

		_this.findDetails(function(ok2) {
			if (!ok1) {
				_this.error = 'Failed to find details in image';
				callback(false);
				return;
			}

			_this.vectorize(function(ok3) {
				if (!ok1) {
					_this.error = 'Failed to vectorize details';
					callback(false);
					return;
				}

				callback(true);
			});
		});
	});
}


Vectorizer.prototype.loadPixels = function(callback) {
	var _this = this;

	console.log("Vectorizer:loadingPixels",this.url);
	
	var img = new Image();
	//console.log("Vectorizer:loadingPixels", Image, img);

	
	img.onload = function(e) {
		var w = img.naturalWidth || img.width;
		var h = img.naturalHeight || img.height;
		
		var canvas = new Canvas(w,h);
		var ctx = canvas.getContext("2d");

		// new Canvas(10,10).getContext("2d").createImageData(10, 10).data;
		// doesn't work!?
		ctx.drawImage(img, 0, 0, w, h);

		var imageData = ctx.createImageData(w, h);
		// now we get the data out too
		var pixelData = imageData.data;

		//var pixels = pixelData.buffer;//new Buffer(pixelData);
		// var buffer new Buffer(w * h * 4);	// empty buffer...
		// now fill it with data!
		console.log("Image loaded, changing config", w, h, img);
		//console.log("Image loaded,pixelData", pixelData);
		//console.log("Image loaded,pixels", pixels);

		// we must convert the image style to the array style...

		_this.width = w;
		_this.height = h;
		_this.pixels = pixelData;

		callback(true);
	};
	img.onerror = function (e) {
		console.error(e);
		console.error("The image URL cannot be loaded. Does the server support CORS?");
		callback(false);
	};
	img.crossOrigin = true;
	img.src = this.url;
	console.log("Vectorizer:loadingPixels src:", this.url);
};
/*
Vectorizer.prototype.loadPixels = function(callback) {
	var _this = this;
	restler.get(this.url, { decoding: 'buffer' }).on('complete', function(result) {
	  if (result instanceof Error) {
		console.error('restler error:', result.message);
		callback(false);
	  } else {
	  	console.log('got ' + result.length + ' bytes of image data');
	  	console.log(result);

	  	try {
			var rawImageData = jpeg.decode(result);
			console.log('rawImageData', rawImageData);
			_this.width = rawImageData.width;
			_this.height = rawImageData.height;
			_this.pixels = rawImageData.data;

			callback(true);
		} catch(e2) {
			// try {
			// 	var t = apngCanvasParser(result);
			// 	t.then(function(images) {
			// 	 	console.log('images', images);
			// 		_this.width = images[0].width;
			// 		_this.height = images[0].height;
			// 		_this.pixels = images[0].data;
			// 		callback(true);
			// 	});
			// }
			// catch(e) {
			// 	console.error('png crash', e, e.stack);
			// }
			console.error('jpg crash', e2, e2.stack);
			callback(false);
		}
	  }
	});
}*/

Vectorizer.prototype.findDetails = function(callback) {
	var _this = this;

	var PX = this.pixels;
	var GX = this.graypixels;

	var PT = [];

	// pass 1 gray it out
	for(var j=0; j<this.height; j++) 
	{
		// get distance down
		var coord = j * this.width;

		// horizontally passing
		for(var i=0; i<this.width; i++) 
		{
			// coord pointer in matrix
			var bo = (coord + i) * 4;

			if (PX[bo + 0] + PX[bo + 1] + PX[bo + 2] > 0 ) console.log(bo, "colour rgba", PX[bo + 0], PX[bo + 1], PX[bo + 2], PX[bo + 3]);
			// colour average
			// R - The color red (from 0-255)
			// G - The color green(from 0 - 255)
			// B - The color blue(from 0 - 255)
			// A - The alpha channel(from 0 - 255; 0 is transparent and 255 is fully visible)
			var c0 = (PX[bo + 0] + PX[bo + 1] + PX[bo + 2]) / 3;

			// kludge
			if (c0===0) {
				c0 = Math.ceil( Math.random()*255 );
				//console.log(c0);
			}

			GX[bo + 0] = c0;
			GX[bo + 1] = c0;
			GX[bo + 2] = c0;
			GX[bo + 3] = 255;
		}
	}

	// pass 2 filter
	for(var j=0; j<this.height; j++) {
		for(var i=0; i<this.width; i++) {
			if (i > 4 && j > 4 && i < (this.width-4) && j < (this.height-4)) {
				var bo = ((j * this.width) + i) * 4;
				var c0 = GX[bo];
				var cl = GX[bo - 4];
				var cr = GX[bo + 4];
				var cu = GX[bo - 4 * this.width];
				var cd = GX[bo + 4 * this.width];
				var rr = (cl + cr + cu + cd) / 4;
				var cc = Math.abs(c0 - rr);
				cc *= cc;
				cc /= 3;
				if (cc > this.threshold) {
					PT.push({ x: i, y: j });
				}
			}
		}
	}

	// remove some points, totally random...
	PT = shuffle(PT);
	PT = PT.slice(0, this.cutoff);

	// add some random side points...
	for(var i=0; i<this.width; i+=30) 
	{
		var v = i;
		v += Math.random() * 30;
		if (v < 0) v = 0;
		if (v > this.width) v = this.width;
		PT.push({ x: v, y: 0 });

		v = i;
		v += Math.random() * 30;
		if (v < 0) v = 0;
		if (v > this.width) v = this.width;
		PT.push({ x: v, y: this.height-1 });
	}

	for(var i=0; i<this.height; i+=30) {
		var v = i;
		v += Math.random() * 30;
		if (v < 0) v = 0;
		if (v > this.height) v = this.height;
		PT.push({ x: 0, y: v });

		v = i;
		v += Math.random() * 30;
		if (v < 0) v = 0;
		if (v > this.height) v = this.height;
		PT.push({ x: this.width - 1, y: v });
	}

	// add some random points inside the image
	for(var i=0; i<100; i++) {
		PT.push({ x: Math.random() * this.width, y: Math.random() * this.height });
	}

	// make sure corners are there
	PT.push({ x: 0, y: 0 });
	PT.push({ x: this.width-1, y: 0 });
	PT.push({ x: this.width-1, y: this.height-1 });
	PT.push({ x: 0, y: this.height-1 });

	this.points = PT.map(function(x) {
    	return [x.x, x.y];
  	});

  	console.log('Generated ' + this.points.length + ' points of detail.');
	callback(true);
}

Vectorizer.prototype.vectorize = function(callback) {
	var _this = this;

	var PX = this.pixels;

	var tris = Delaunay.triangulate(this.points);
	console.log('tris.length / 3', tris.length / 3);
	console.log('tris', tris);

	var tricolors = [];
	var trisoutput = [];

	for(var i=0; i<tris.length; i+=3) {
		var v0 = tris[i + 0];
		var v1 = tris[i + 1];
		var v2 = tris[i + 2];

		var x0 = this.points[v0][0];
		var y0 = this.points[v0][1];
		var x1 = this.points[v1][0];
		var y1 = this.points[v1][1];
		var x2 = this.points[v2][0];
		var y2 = this.points[v2][1];

		var cx = Math.round((x0 + x1 + x2) / 3);
		var cy = Math.round((y0 + y1 + y2) / 3);
		
		var bo = (cy * this.width + cx) * 4;

		tricolors.push([
			Math.ceil(Math.random() * 255),
			Math.ceil(Math.random() * 255),
			Math.ceil(Math.random() * 255),
		]);
		// tricolors.push([
		// 	PX[bo + 0],
		// 	PX[bo + 1],
		// 	PX[bo + 2],
		// ]);
	}


	for(var i=0; i<Math.floor(tris.length / 3); i++) {
		var v0 = tris[i * 3 + 0];
		var v1 = tris[i * 3 + 1];
		var v2 = tris[i * 3 + 2];

		var cc = tricolors[i];
		
		var x0 = Math.floor(this.points[v0][0]);
		var y0 = Math.floor(this.points[v0][1]);
		var x1 = Math.floor(this.points[v1][0]);
		var y1 = Math.floor(this.points[v1][1]);
		var x2 = Math.floor(this.points[v2][0]);
		var y2 = Math.floor(this.points[v2][1]);

		trisoutput.push({
			x0: x0,
			y0: y0,
			x1: x1,
			y1: y1,
			x2: x2,
			y2: y2,

			r: cc[0],
			g: cc[1],
			b: cc[2],
		});
	}

	this.tris = trisoutput;

	callback(true);
}

module.exports = Vectorizer;
