// Built-in paths keep cards usable offline and before the source grant.
const symbols = {
  image: ["Image", "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 4 4 4-5 5 6M10 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0"],
  video: ["Video", "M4 5h10q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM16 10l6-4v12l-6-4"],
  audio: ["Audio", "M9 17.5V6l11-3v12M9 10l11-3M9 17.5a3.5 2.7 0 1 1-7 0 3.5 2.7 0 1 1 7 0M20 15a3.5 2.7 0 1 1-7 0 3.5 2.7 0 1 1 7 0"],
  file: ["File", "M14 2H6q-2 0-2 2v16q0 2 2 2h12q2 0 2-2V8ZM14 2v6h6M8 13h8M8 17h5"],
  pdf: ["PDF", "M5 10V4q0-2 2-2h7l6 6v2M14 2v6h6M5 21h14M3 18v-5h2.5a1.5 1.5 0 0 1 0 3H3M10 13v5h1.5a2.5 2.5 0 0 0 0-5ZM17 18v-5h4M17 15.5h3"],
  archive: ["ZIP archive", "M14 2H6q-2 0-2 2v16q0 2 2 2h12q2 0 2-2V8ZM14 2v6h6M8 5h1M10 7.5h1M8 10h1M10 12.5h1M8 15h3v3H8Z"],
  show: ["", "M2 12q10-15 20 0-10 15-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0"],
  download: ["", "M12 3v12m-5-5 5 5 5-5M3 15v4q0 2 2 2h14q2 0 2-2v-4"]
};

export function fileIcon(kind) {
  const [label, path] = symbols[kind];
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.classList.add("lockr-icon");
  if (label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
  } else {
    svg.setAttribute("aria-hidden", "true");
  }
  const line = document.createElementNS(ns, "path");
  line.setAttribute("d", path);
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "currentColor");
  line.setAttribute("stroke-width", kind === "pdf" ? "1.6" : "1.9");
  line.setAttribute("stroke-linecap", "round");
  line.setAttribute("stroke-linejoin", "round");
  svg.append(line);
  return svg;
}
