"use strict";
const {uiError} = require("../ui/i18n.cjs");

// DeepSeek's documented per-image upper bound; reserve it separately from text tokens.
const DEEPSEEK_IMAGE_TOKENS = 1024;
function validateImageProvider(settings) {
    if (!["local", "deepseek"].includes(settings.providerMode)) throw uiError("imageProviderUnsupported");
    if (settings.providerMode === "deepseek" && !["deepseek-flash", "deepseek-v4-flash-vision-exp"].includes(settings.model)) throw uiError("imageDeepseekModel");
}
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
function discordImageUrl(value) {
    let url; try {url = new URL(value);} catch {throw uiError("imageInvalid");}
    const host = url.hostname.toLowerCase();
    const attachment = ["cdn.discordapp.com", "media.discordapp.net"].includes(host) && /^\/(?:ephemeral-)?attachments\//.test(url.pathname);
    const proxy = /^(?:images-ext-[12]|media)\.discordapp\.net$/.test(host) && url.pathname.startsWith("/external/");
    if (url.protocol !== "https:" || url.username || url.password || (!attachment && !proxy)) throw uiError("imageInvalid");
    url.hash = ""; return url.href;
}
function imageIdentity(value) {
    const url = new URL(discordImageUrl(value));
    if (/\/(?:ephemeral-)?attachments\//.test(url.pathname)) url.hostname = "cdn.discordapp.com";
    url.search = ""; return url.href;
}
function imageMime(bytes) {
    if (bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value)) return "image/png";
    if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
    const text = Array.from(bytes.slice(0, 12), value => String.fromCharCode(value)).join("");
    if (/^GIF8[79]a/.test(text)) return "image/gif";
    if (text.startsWith("RIFF") && text.slice(8) === "WEBP") return "image/webp";
    return null;
}

// Bound decoded allocations before browser/model decoding; Base64 length is not a visual-token estimate.
const IMAGE_MAX_PIXELS = 16 * 1024 * 1024, IMAGE_MAX_SIDE = 8192;
function imageDimensions(bytes, mime) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = (offset, count) => Array.from(bytes.slice(offset, offset + count), value => String.fromCharCode(value)).join("");
    const le24 = offset => bytes[offset] + bytes[offset + 1] * 256 + bytes[offset + 2] * 65536;
    let width, height;
    if (mime === "image/png" && bytes.length >= 33 && view.getUint32(8) === 13 && text(12, 4) === "IHDR") {
        width = view.getUint32(16); height = view.getUint32(20);
    } else if (mime === "image/gif" && bytes.length >= 13) {
        width = view.getUint16(6, true); height = view.getUint16(8, true);
    } else if (mime === "image/jpeg") {
        let offset = 2;
        while (offset + 3 < bytes.length) {
            if (bytes[offset++] !== 255) break;
            while (bytes[offset] === 255) offset++;
            const marker = bytes[offset++];
            if (marker === 0xD9 || marker === 0xDA) break;
            if (marker === 1 || (marker >= 0xD0 && marker <= 0xD8)) continue;
            if (offset + 2 > bytes.length) break;
            const size = view.getUint16(offset);
            if (size < 2 || offset + size > bytes.length) break;
            if ([0xC0,0xC1,0xC2,0xC3,0xC5,0xC6,0xC7,0xC9,0xCA,0xCB,0xCD,0xCE,0xCF].includes(marker) && size >= 8) {
                height = view.getUint16(offset + 3); width = view.getUint16(offset + 5); break;
            }
            offset += size;
        }
    } else if (mime === "image/webp" && bytes.length >= 25) {
        const kind = text(12, 4);
        if (kind === "VP8X" && bytes.length >= 30) {width = le24(24) + 1; height = le24(27) + 1;}
        else if (kind === "VP8L" && bytes[20] === 47) {
            const packed = view.getUint32(21, true); width = (packed & 0x3fff) + 1; height = ((packed >>> 14) & 0x3fff) + 1;
        } else if (kind === "VP8 " && bytes.length >= 30 && text(23, 3) === "\x9d\x01\x2a") {
            width = view.getUint16(26, true) & 0x3fff; height = view.getUint16(28, true) & 0x3fff;
        }
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw uiError("imageFormat");
    if (width > IMAGE_MAX_SIDE || height > IMAGE_MAX_SIDE || width * height > IMAGE_MAX_PIXELS) throw uiError("imageTooLarge");
    return {width, height};
}
function inspectImage(image, allowWebp = false) {
    if (!image || typeof image.dataUrl !== "string") throw uiError("imageFormat");
    if (image.dataUrl.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4 + 64) throw uiError("imageTooLarge");
    const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.dataUrl);
    if (!match || match[1] !== image.mime || (!allowWebp && image.mime === "image/webp")) throw uiError("imageFormat");
    const exported = require("buffer"), BufferType = exported.Buffer || exported;
    const bytes = BufferType.from(match[2], "base64");
    if (!bytes.length || imageMime(bytes) !== image.mime) throw uiError("imageFormat");
    if (bytes.length > IMAGE_MAX_BYTES) throw uiError("imageTooLarge");
    return {...image, bytes: bytes.length, ...imageDimensions(bytes, image.mime)};
}

module.exports = {DEEPSEEK_IMAGE_TOKENS, validateImageProvider, IMAGE_MAX_BYTES, discordImageUrl, imageIdentity, imageMime, imageDimensions, inspectImage};
