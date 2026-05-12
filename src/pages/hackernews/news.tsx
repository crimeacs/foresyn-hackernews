// /news → /news/1, but Next can resolve directly. Re-export the [page] handler
// with page=1 baked in so the bare /news URL still works.
import NewsPage, { getServerSideProps as nestedGSSP } from "./news/[page]";
import type { GetServerSideProps } from "next";

export const getServerSideProps: GetServerSideProps = async (ctx) => {
  return nestedGSSP({ ...ctx, params: { ...(ctx.params ?? {}), page: "1" } });
};

(NewsPage as { requireAuth?: boolean; useLayout?: boolean }).requireAuth = false;
(NewsPage as { requireAuth?: boolean; useLayout?: boolean }).useLayout = false;
export default NewsPage;
