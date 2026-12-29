// Walk back once, even for long runs of punctuation after a URL.
export function trimLinkPunctuation(token) {
  let end = token.length;
  while (end && /[.,!;:?)\]}"'”]/.test(token[end - 1])) end--;
  return token.slice(0, end);
}
