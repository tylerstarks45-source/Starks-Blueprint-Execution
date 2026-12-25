# Project Genesis orbital-room asset provenance

Last checked: 2026-12-18

## Earth daytime surface

- Source: NASA Earth Observatory, Blue Marble Next Generation July 2004 base map.
- Source page: https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/
- Image: https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-base/july/world.200407.3x5400x2700.jpg
- Use: resized to 3072 × 1536 WebP and mildly lifted in gamma; used as the daytime equirectangular albedo.
- Rights: NASA Earth Science Data Systems says NASA ESD content is generally not copyrighted; third-party content is identified on the source page and remains subject to its own terms. NASA source attribution is retained here.
- Policy: https://www.earthdata.nasa.gov/engage/open-data-services-software/data-use-policy

## Earth nighttime city lights

- Source: NASA Earth Observatory, Earth at Night / Black Marble 2016 0.1-degree global map.
- Source page: https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/
- Image: https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144898/BlackMarble_2016_01deg.jpg
- Use: converted to grayscale, threshold-adjusted to emphasize bright settlement networks, resized to 3072 × 1536 WebP, and sampled only on the shader's night side.
- Rights: NASA Earth Science Data Systems data-use policy above; NASA source attribution is retained here.

## Cloud layer

- Source: Matthew Eason, `live-cloud-maps`, `clouds-alpha.png`.
- Repository and license: https://github.com/matteason/live-cloud-maps
- Source image: https://clouds.matteason.co.uk/images/4096x2048/clouds-alpha.png
- License: CC0 1.0 as declared in the repository's `LICENSE.md`.
- Use: resized to 3072 × 1536 WebP with alpha. This is a static snapshot bundled with the app; hurricane-like appearance, cloud-shell rotation, and occasional lightning are simulated. No live weather is queried or claimed.

## Bronze floor artwork and height detail

- Source: The Walters Art Museum, *Archangel Michael Slaying the Dragon*, Master of Saint Verdiana, 1380–1389, accession 37.705.
- Object record: https://art.thewalters.org/object/37.705
- Image record: https://art.thewalters.org/detail/37741/archangel-michael-slaying-the-dragon
- Image: https://art.thewalters.org/images/art/PS1_37.705_Fnt_DD_T08.jpg
- Rights: CC0 1.0, as declared by the Walters Art Museum for this digital image.
- Use: cropped to a square and color-tinted to dark bronze for the medallion albedo; a grayscale derivative is sampled once at scene initialization to generate a normal map. It is a 2.5D image-derived relief treatment on a raised physical plate, not a scanned 3D sculpture.

## Reference-image boundary

The owner-provided SGG command-room image is used only as a visual composition reference. It is not loaded into the app, used as a background, or redistributed as a rendered texture.
