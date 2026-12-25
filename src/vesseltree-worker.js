import { VesselTree } from './vesseltree.js';

self.onmessage = ({ data }) => {
  const tree = new VesselTree(data);
  const arrays = [tree.xyz, tree.of, tree.start, tree.next, tree.piece, tree.dist, tree.prev, tree.node, tree.gone];
  for (const v of tree.vessels) {
    arrays.push(v.at);
    delete v.pos; delete v.idx; // the caller already owns the original mesh buffers
  }
  self.postMessage(tree, [...new Set(arrays.map((a) => a.buffer))]);
};
