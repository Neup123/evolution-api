// A loopback address is necessary but does not prove process or volume isolation.
export function requireShadowTarget(url, isolated) {
 if (isolated !== '1' || url !== 'postgresql://shadow_test@127.0.0.1:1009/shadow_test') {
  throw new Error('Disposable loopback shadow database on permitted port 1009 required');
 }
 return url;
}
