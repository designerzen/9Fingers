
import potrace from 'potrace';

const defaultOptions =  {
  background: "transparent",
  color: "currentColor",
  threshold: 120,
  steps: 5,   // 3
  // FILL_DOMINANT - most frequent color in range (used by default),
  // FILL_MEAN - arithmetic mean (average),
  // FILL_MEDIAN - median color,
  // FILL_SPREAD - ignores color information of the image and just spreads colors
  // equally in range 0..<threshold> (or <threshold>..255 if blackOnWhite is set to false),
  fillStrategy: potrace.Posterizer.FILL_DOMINANT
}

export const loadAndConvertImageToOutlineSVG = (image, options) => {

  const settings = Object.assign({}, defaultOptions, options )
  return new Promise((resolve, reject) => {
    potrace.trace(image, settings, (err, svg) => {
      if (err) {
        reject(err);
      } else {
        resolve(svg);
      }
    });
  });
};