import { openFile, openThumbnail, parseFile, passwordShare } from "./reader.js";
import { createAttachments } from "./attachments.js";
import { createViewer } from "./viewer.js";

// Standalone integration for any EpixFrame client. Pass the frame directly
// or supply a lazy getter if the scripts run before the app is constructed.
export function create({ frame, links = globalThis.EpixFrame?.links, inlineImage, pdfViewer } = {}) {
  if (!frame || !links?.parsePublicFile) throw new TypeError("Expected a frame and EpixFrame.links");
  const getFrame = typeof frame === "function" ? frame : () => frame;
  const parse = href => parseFile(links, href);
  const accepts = href => !!parse(href);
  const portable = href => accepts(href) || passwordShare(links, href);
  const files = {
    parse,
    accepts,
    acceptsLink: portable,
    reference(address, path, sha512) {
      const url = "epix://" + address + "/" + path + "?sha512=" + sha512;
      const link = parse(url);
      if (!link || link.address !== address || link.sha512 !== sha512) return null;
      return url;
    },
    isPicture(href) {
      return !!inlineImage && !!links.parsePublicFile(href) && inlineImage.accepts(href);
    },
    portableText(text, start, end) {
      return links.portableText(text, portable, start, end);
    },
    portablePaste(value, start, end, pasted) {
      return links.portablePaste(value, start, end, pasted, portable);
    },
    installPaste(root, selector) {
      return links.installPaste(root, portable, selector);
    },
    openLocal(href, signal = new AbortController().signal) {
      return openFile(links, getFrame(), href, signal, true);
    },
    thumbnail(href, signal = new AbortController().signal) {
      return openThumbnail(links, getFrame(), href, signal);
    },
    open(href, signal = new AbortController().signal) {
      return openFile(links, getFrame(), href, signal, false);
    }
  };
  return Object.assign(files, createViewer(files, getFrame, inlineImage, pdfViewer, links),
    createAttachments(getFrame, links, pdfViewer?.address));
}
