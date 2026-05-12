// /item?id=X re-export — Pages Router resolves /item.tsx for /item?id=...
// The shared implementation lives in /item/[id].tsx; we delegate via SSP.
import ItemPage, { getServerSideProps as nestedGSSP } from "./item/[id]";
import type { GetServerSideProps } from "next";

export const getServerSideProps: GetServerSideProps = async (ctx) => {
  const id = (ctx.query.id ?? "").toString();
  return nestedGSSP({ ...ctx, params: { ...(ctx.params ?? {}), id } });
};

(ItemPage as { requireAuth?: boolean; useLayout?: boolean }).requireAuth = false;
(ItemPage as { requireAuth?: boolean; useLayout?: boolean }).useLayout = false;
export default ItemPage;
