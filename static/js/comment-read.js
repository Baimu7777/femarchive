// Route comment bodies through the library. Totals contain no reader text.
export function commentReadURL(url) {
  const params=new URL(url).searchParams;
  if (params.get('type')==='count') return url;
  params.set('operation','comments');
  return '/api/community?'+params;
}

export function readComments(url,options) {
  return fetch(commentReadURL(url), {...options,cache:'no-store',redirect:'error'});
}
