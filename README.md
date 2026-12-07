# ImgPress - Image Compression Service

A high-performance batch image compression service built with Node.js and Sharp. Compress images to multiple formats (WebP, AVIF, PNG, JPEG, GIF) with smart quality optimization and resize capabilities.

## Features

- 🚀 **High-Performance**: Multi-format support with optimized compression algorithms
- 📦 **Batch Processing**: Select up to 20 files in the UI; each upload is a separate request (up to 50 MiB by default).
- 🎨 **Multiple Formats**: WebP, AVIF, JPEG, PNG, GIF with auto-detection
- 🔧 **Compression presets**: Choose encoding speed and PNG lossless or palette output
- 📏 **Resize Support**: Optional width-based resizing with Lanczos3 kernel
- 🌐 **Web UI**: Interactive drag-and-drop interface included
- 🐳 **Docker Ready**: Production-ready Docker multi-stage build
- ⚙️ **Highly Configurable**: Comprehensive environment variables

## Quick Start

### Prerequisites
- Node.js 20.9+ or Docker

### Installation

```bash
# Clone repository
git clone <repository-url>
cd img-optimize

# Install dependencies
cd server
npm install

# Run server
npm start
```

The server will start on `http://localhost:3000`

### Docker Setup

```bash
# Build image
docker build -t imgpress .

# Run container
docker run -d \
  -p 3000:3000 \
  -e PORT=3000 \
  imgpress
```

## API Documentation

### Compress Single Image

**Endpoint:** `POST /compress/one`

**Request:**
- Content-Type: `multipart/form-data`
- Form field: `file` (required) - Image file to compress

**Query Parameters:**

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `format` | string | `webp` | Output format: `smart`, `auto` (keep input format where supported), `webp`, `avif`, `jpeg`, `png`, or `gif` |
| `quality` | number | `80` | Lossy encoding quality (1–100); not used by lossless PNG |
| `width` | positive integer or `original` | `1600` | Max oriented width in pixels, or `original` for no resize |
| `preset` | string | `balanced` | Encoding effort: `fast`, `balanced`, or `smallest` |
| `pngMode` | string | `lossless` | `lossless` or `palette` (lossy) |

**Smart** (the UI default) keeps the selected dimensions. For ordinary 8-bit PNG it compares lossless WebP with PNG; the quality slider does not reduce PNG detail. For JPEG it tries WebP at the selected quality, then compares decoded colour and edge detail against the reference. At original dimensions it keeps the original JPEG if the candidate is larger or fails the check. On a resize, the reference is the resized image, not the full-size original. For large outputs the quality check uses samples, not a guarantee that every pixel is indistinguishable.

For JPEG, Fast tries one encoding; Balanced and Smallest can try one higher quality before falling back. When a resized JPEG cannot pass the check, Smart uses lossless WebP of the resized pixels rather than silently returning the original dimensions.

Smart preserves the original bytes (including metadata) for unresized GIF, WebP, AVIF, animated PNG, and JPEG/PNG outside its conversion range (e.g. embedded ICC profiles or high bit depth). Request an explicit format for a forced conversion. The API default remains WebP.

`auto` keeps the input format where supported (or uses WebP for animation incompatible with that format) and returns the original file if encoding it without resizing would not reduce its size. The original file retains all its metadata. Explicit format selections are returned even when larger. Animated input requires GIF or WebP output; JPEG output rejects images with transparency.

**Success (200):** the body contains the image bytes. Use `Content-Type` to identify the output format, including when `format=auto`. The API no longer returns JSON with a base64 `data` field. Compare the input file size with the downloaded byte count to calculate savings.

**Errors:** non-2xx responses contain JSON with an `error` string. Invalid requests return `400`, oversized uploads `413`, and unsupported or invalid images `422`. A full server returns `503` before buffering the upload; a job exceeding its deadline returns `504`. The web client does not automatically retry.

**cURL Example:**
```bash
# Basic compression
curl -X POST \
  -F "file=@image.jpg" \
  -o image.webp http://localhost:3000/compress/one

# Custom format and quality
curl -X POST \
  -F "file=@image.jpg" \
  -o image.avif "http://localhost:3000/compress/one?format=avif&quality=75&width=1200"

# Auto-detect format
curl -X POST \
  -F "file=@image.jpg" \
  -o optimized-image "http://localhost:3000/compress/one?format=auto"
```

**JavaScript Example:**
```javascript
const formData = new FormData();
formData.append('file', fileInput.files[0]);

const response = await fetch('/compress/one?format=webp&quality=80&width=1600', {
  method: 'POST',
  body: formData
});

if (!response.ok) throw new Error((await response.json()).error);
const image = await response.blob();
// image.type is the output MIME type; image.size is the compressed byte count.
```

## Configuration

Server behavior is controlled via environment variables:

```bash
# Port & Timeouts
PORT=3000
SERVER_TIMEOUT_MS=300000
KEEP_ALIVE_TIMEOUT_MS=360000
HEADERS_TIMEOUT_MS=361000
COMPRESS_TIMEOUT_MS=300000
MAX_ACTIVE_JOBS=2                 # Per server process, across all clients

# Image Size Limits
MAX_IMAGE_SIDE_PX=20000          # Max width/height per side
MAX_IMAGE_MEGAPIXELS=200          # Max total megapixels
MAX_FILE_SIZE_MB=50               # Max file size per upload
MAX_FILES=20                      # Multipart limit; /compress/one accepts one file

# Compression Defaults
DEFAULT_QUALITY=80                # Default quality (1-100)
DEFAULT_WIDTH=1600                # Default resize width

# Advanced
DITHER_MAX=0.7                    # Dither amount for PNG (max)
DITHER_MIN=0.3                    # Dither amount for PNG (min)
SHARP_CONCURRENCY=0               # libvips threads per image, not the HTTP job limit
```

## Performance Notes

### Supported Formats & Optimization

| Format | Best For | Default Quality | Notes |
|--------|----------|-----------------|-------|
| **WebP** | Web delivery | 80 | Supports transparency and animation |
| **AVIF** | Web delivery | 80 | Modern format; encoding can be slower |
| **JPEG** | Compatibility | 80 | No transparency or animation |
| **PNG** | Graphics and transparency | Lossless | Optional lossy palette mode |
| **GIF** | Animation | Dithered | Limited colors |


### Image Processing

- **Orientation**: Applies EXIF orientation before resizing; encoded outputs strip metadata.
- **Resize**: Uses Lanczos3 kernel for high-quality downsampling.
- **Color Space**: Converts to sRGB.
- **Effort**: Presets trade encoding speed for compression. PNG palette mode quantizes colors and may alter the image.

## Web UI

Open `http://localhost:3000` in your browser to access the ImgPress web interface with:
- Drag & drop image upload
- Format selection
- Quality control
- Real-time compression stats
- Batch processing

## Development

### Project Structure

```
img-optimize/
├── server/
│   ├── server.js         # Express server & compression logic
│   └── package.json      # Dependencies
├── client/
│   ├── index.html        # Web UI
│   ├── script.js         # Frontend logic
│   └── styles.css        # Styling
├── Dockerfile            # Container configuration
└── README.md             # This file
```

### Local Development

```bash
cd server
npm install
npm start
```

Visit `http://localhost:3000`

## Size Limits

- **Per File**: 50 MB max
- **Per Request**: 1 file (`file`); the UI queues batches of up to 20 files.
- **Image Dimensions**: 20,000 px per side max
- **Total Megapixels**: 200 MP max

## Error Handling

Common error messages:

| Error | Cause | Solution |
|-------|-------|----------|
| `file required` | No file in request | Include `file` in form data |
| `Image too large: WxHpx` | Exceeds MAX_IMAGE_SIDE_PX | Request pre-resized image or adjust limit |
| `Image too large: NMP` | Exceeds MAX_IMAGE_MEGAPIXELS | Request lower resolution image |
| `Processing timeout` | Server busy | Reduce quality/disable processing, retry |

## CORS

The API accepts requests from all origins. Customize CORS in `server.js` if needed:

```javascript
res.setHeader('Access-Control-Allow-Origin', '*') // Change '*' to specific domain
```

## License

MIT

## Support

For issues, features, or questions, please open an issue on the repository.
