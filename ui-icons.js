const paths = {
  temp:'M9 3h6m-5 0v7L4 20q-.3 1 1 1h14q1.3 0 1-1l-6-10V3M8 14h8',
  operations:'M3 4h18v14H3zM8 21h8M12 18v3M5 11h4l2-4 3 7 1-3h4',
  more:'M4 12h.01m7.99 0h.01m7.99 0h.01',
  overview:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  appearance:'M12 3a9 9 0 100 18c4 0-1-6 4-6h2c5 0 4-12-6-12ZM7 11h.2M10 7.5h.2M15 8h.2M18 11h.2',
  social:'M16 8a4 4 0 11-8 0 4 4 0 018 0ZM4 21a8 7 0 0116 0',
  analytics:'M4 3v17h17M9 15v-4M14 15V5M19 15V9',
  files:'M3 5h7l2 3h9v12H3Z', security:'M12 2l8 4v6q0 6-8 10-8-4-8-10V6ZM9 12l2 2 4-5',
  activity:'M3 12h4l3-8 4 16 3-8h4', lock:'M5 10h14v11H5zM8 10V7a4 4 0 018 0v3',
  undo:'M8 5l-5 5 5 5M3 10h11a6 6 0 010 12',redo:'M16 5l5 5-5 5M21 10H10a6 6 0 000 12',
  panel:'M3 4h18v16H3zM9 4v16',compose:'M12 5H4v15h15v-8M10 14l1-4 8-8 3 3-8 8Z',
  INBOX:'M3 13l3-9h12l3 9v7H3ZM3 13h5l2 3h4l2-3h5',
  ALL:'M3 5h18v14H3zM3 6l9 7 9-7', STARRED:'M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z',
  SENT:'M2 9l20-7-7 20-4-9ZM11 13L22 2', LOCAL_DRAFTS:'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4',
  DRAFT:'M4 20h16M5 16l1-4 10-10 3 3L9 15Z', SPAM:'M12 3L2 20h20ZM12 9v4m0 3v.1',
  TRASH:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  archive:'M3 4h18v5H3zM5 9v11h14V9M10 13h4', reply:'M10 5L3 12l7 7v-5c6 0 9 2 11 5 0-7-3-10-11-10Z',
  refresh:'M20 10a8 8 0 10-1 7M20 4v6h-6', add:'M12 4v16M4 12h16', remove:'M4 12h16',
  command:'M9 9V6a3 3 0 10-3 3h12a3 3 0 10-3-3v12a3 3 0 103-3H6a3 3 0 103 3Z',
  picture:'M3 4h18v16H3zM3 17l6-6 5 5 3-3 4 4M16 8h.5', expand:'M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6',
  search:'M17 10a7 7 0 11-14 0 7 7 0 0114 0Zm-2 5 6 6',filter:'M3 7h10m4 0h4M3 17h4m4 0h10M13 4v6h4V4zM7 14v6h4v-6z'
};
export function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  for (const [name,value] of Object.entries({viewBox:'0 0 24 24',width:17,height:17,'aria-hidden':true,fill:'none',stroke:'currentColor','stroke-linecap':'round','stroke-linejoin':'round','stroke-width':1.65})) svg.setAttribute(name,value);
  const path = document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',paths[key] || paths.ALL);
  svg.append(path);
  return svg;
}
export function decorate(button,key,label = button.textContent.trim(),compact = false) {
  button.title = label;
  button.setAttribute('aria-label',label);
  const caption = document.createElement('span');
  caption.textContent = label;
  button.replaceChildren(icon(key));
  if (!compact) button.append(caption);
}
