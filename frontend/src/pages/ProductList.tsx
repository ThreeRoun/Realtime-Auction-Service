import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import ProductCard from "../components/ProductCard";
import AuctionTabs, { type AuctionTab } from "../components/AuctionTabs";
import type { Product } from "../data/products";
import {
  connectLobbySocket,
  type LobbyEvent,
  type SocketStatus,
} from "../websocket/auctionSocket";
import { BRAND } from "../config/brand";

type ProductSort =
  | "latest"
  | "deadline"
  | "end-latest"
  | "price-asc"
  | "price-desc";

const PRODUCT_SORT_OPTIONS: Record<
  AuctionTab,
  { value: ProductSort; label: string }[]
> = {
  active: [
    { value: "latest", label: "최신 등록순" },
    { value: "deadline", label: "마감 임박순" },
    { value: "price-asc", label: "가격 낮은순" },
    { value: "price-desc", label: "가격 높은순" },
  ],
  ended: [
    { value: "latest", label: "최신 등록순" },
    { value: "end-latest", label: "마감일 최신순" },
    { value: "price-asc", label: "가격 낮은순" },
    { value: "price-desc", label: "가격 높은순" },
  ],
};

function ProductList() {
  const [products, setProducts] = useState<Product[]>([]);
  const [loadedTab, setLoadedTab] = useState<AuctionTab | null>(null);
  const [error, setError] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const [sortBy, setSortBy] = useState<ProductSort>("latest");

  const activeTab: AuctionTab =
    searchParams.get("tab") === "ended" ? "ended" : "active";

  const sortOptions = PRODUCT_SORT_OPTIONS[activeTab];

  const effectiveSortBy = sortOptions.some(
    (option) => option.value === sortBy
  )
    ? sortBy
    : "latest";

  const loading = loadedTab !== activeTab;

  const setActiveTab = (tab: AuctionTab) => {
    if (tab === activeTab) return;

    setSortBy("latest");

    const nextParams = new URLSearchParams(searchParams);

    if (tab === "ended") {
      nextParams.set("tab", "ended");
    } else {
      nextParams.delete("tab");
    }

    setSearchParams(nextParams);
  };
  const [socketStatus, setSocketStatus] =
    useState<SocketStatus>("connecting");

  const loadProducts = useCallback((signal?: AbortSignal) => {
    const url =
      activeTab === "active"
        ? "/api/products"
        : "/api/products?status=ended";

    return fetch(url, { signal })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error("상품 목록 조회 실패");
        }

        const data: Product[] = await response.json();

        if (!signal?.aborted) {
          setProducts(data);
          setError(false);
        }
      })
      .catch((error) => {
        if (!signal?.aborted) {
          console.error("상품 목록 조회 실패:", error);
          setError(true);
        }
      });
  }, [activeTab]);

  useEffect(() => {
    const controller = new AbortController();

    loadProducts(controller.signal).finally(() => {
      if (!controller.signal.aborted) {
        setLoadedTab(activeTab);
      }
    });

    return () => {
      controller.abort();
    };
  }, [activeTab, loadProducts]);

  // 실시간 경매 이벤트를 현재 목록에 반영한다.
  useEffect(() => {
    const controller = new AbortController();

    const handleEvent = (data: LobbyEvent) => {
      switch (data.event) {
        case "bid_placed":
        case "bid_cancelled":
          if (activeTab === "active") {
            setProducts((prev) =>
              prev.map((p) =>
                p.id === data.product_id
                  ? { ...p, currentPrice: data.current_price }
                  : p
              )
            );
          }
          break;

        case "auction_extended":
          if (activeTab === "active") {
            setProducts((prev) =>
              prev.map((p) =>
                p.id === data.product_id
                  ? { ...p, endAt: data.new_end_at, status: "EXTENDED" }
                  : p
              )
            );
          }
          break;

        case "auction_closed":
        case "auction_cancelled":
          // 종료 및 취소된 경매를 현재 탭에 맞게 다시 조회한다.
          loadProducts(controller.signal);
          break;
      }
    };

    const connection = connectLobbySocket({
      onEvent: handleEvent,
      onReconnect: () => {
        loadProducts(controller.signal);
      },
      onStatusChange: setSocketStatus,
    });

    return () => {
      controller.abort();
      connection.close();
    };
  }, [activeTab, loadProducts]);

  const sortedProducts = useMemo(() => {
    const items = [...products];

    const compareLatest = (a: Product, b: Product) =>
      new Date(b.createdAt).getTime() -
      new Date(a.createdAt).getTime();

    return items.sort((a, b) => {
      switch (effectiveSortBy) {
        case "deadline":
          return (
            new Date(a.endAt).getTime() -
              new Date(b.endAt).getTime() ||
            compareLatest(a, b)
          );

        case "end-latest":
          return (
            new Date(b.endAt).getTime() -
              new Date(a.endAt).getTime() ||
            compareLatest(a, b)
          );

        case "price-asc":
          return (
            a.currentPrice - b.currentPrice ||
            compareLatest(a, b)
          );

        case "price-desc":
          return (
            b.currentPrice - a.currentPrice ||
            compareLatest(a, b)
          );

        case "latest":
        default:
          return compareLatest(a, b);
      }
    });
  }, [products, effectiveSortBy]);

  return (
    <main className="page-container product-list-page">
      <section className="auction-hero">
        <div className="auction-hero-content">
          <span className="auction-hero-eyebrow">
            {BRAND.subtitle}
          </span>

          <h2>
            {BRAND.headline[0]}
            <br />
            {BRAND.headline[1]}
          </h2>

          <p className="auction-hero-benefit">
            {BRAND.signupBenefit}
          </p>

          <a href="#auction-list" className="hero-button">
            경매 둘러보기
            <span aria-hidden="true"> →</span>
          </a>
        </div>

        <div className="auction-hero-visual" aria-hidden="true">
          <div className="hero-orbit hero-orbit-outer" />
          <div className="hero-orbit hero-orbit-inner" />
          <img src={BRAND.logo} alt="" />
        </div>
      </section>

      <section
        id="auction-list"
        className="page-header product-list-header"
      >
        <div>
          <h1>경매 상품 목록</h1>
          <p>
            진행 중이거나 종료된 경매 상품을 확인해보세요.
          </p>
        </div>

        <div
          className={`live-connection connection-${socketStatus}`}
          role="status"
        >
          <span className="connection-dot" aria-hidden="true" />

          {socketStatus === "open"
            ? "실시간 연결"
            : socketStatus === "reconnecting"
              ? "재연결 중"
              : socketStatus === "closed"
                ? "연결 끊김"
                : "연결 중"}
        </div>
      </section>

      {socketStatus === "reconnecting" && (
        <div className="socket-status socket-warning">
          실시간 연결이 끊겨 다시 연결하는 중입니다...
        </div>
      )}

      {socketStatus === "closed" && (
        <div className="socket-status socket-error">
          실시간 연결이 끊겼습니다. 새로고침해 주세요.
        </div>
      )}

      <div className="product-list-toolbar">
        <AuctionTabs
          activeTab={activeTab}
          onTabChange={setActiveTab}
        />

        <div className="product-list-controls">
          {!loading && !error && (
            <span className="product-list-count">
              총 <strong>{products.length}</strong>개 상품
            </span>
          )}

          <select
            className="product-sort-select"
            aria-label="상품 정렬 기준"
            value={effectiveSortBy}
            onChange={(event) =>
              setSortBy(event.target.value as ProductSort)
            }
            disabled={loading || error || products.length === 0}
          >
            {sortOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <div className="list-state" role="status">
          <div className="loading-spinner" aria-hidden="true" />
          <p>상품 목록을 불러오는 중입니다...</p>
        </div>
      ) : error ? (
        <div className="list-state list-state-error" role="alert">
          <span className="list-state-icon" aria-hidden="true">
            !
          </span>
          <p>상품 목록을 불러오지 못했습니다.</p>
          <button
            type="button"
            className="list-retry-button"
            onClick={() => window.location.reload()}
          >
            다시 시도
          </button>
        </div>
      ) : products.length === 0 ? (
        <div className="list-state">
          <span className="list-state-icon" aria-hidden="true">
            <svg
              width="32"
              height="32"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 7l8-4 8 4v10l-8 4-8-4z" />
              <path d="M4 7l8 4 8-4M12 11v10" />
            </svg>
          </span>

          <p>
            {activeTab === "active"
              ? "현재 진행 중인 경매가 없습니다."
              : "종료된 경매가 없습니다."}
          </p>

          <small>
            새로운 경매 상품을 기다려 주세요.
          </small>
        </div>
      ) : (
        <section className="product-grid">
          {sortedProducts.map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </section>
      )}
    </main>
  );
}

export default ProductList;
