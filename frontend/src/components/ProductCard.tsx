import { Link } from "react-router-dom";
import type { Product } from "../data/products";
import AuctionCountdown from "./AuctionCountdown";
import { LIVE_STATUSES, getStatusLabel } from "../data/productStatus";
import { formatDateTime } from "../utils/formatDateTime";

interface ProductCardProps {
  product: Product;
}

function ProductCard({ product }: ProductCardProps) {
  const isLive = LIVE_STATUSES.includes(product.status);

  return (
    <article className="product-card">
      <div className="product-image">
        {product.imageUrl ? (
          <img
            src={product.imageUrl}
            alt={product.title}
            loading="lazy"
          />
        ) : (
          <div className="product-image-placeholder">
            <svg
              width="44"
              height="44"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <circle cx="8.5" cy="8.5" r="1.5" />
              <path d="m21 15-5-5L5 21" />
            </svg>
            <span>상품 이미지 없음</span>
          </div>
        )}

        <div className="product-status">
          <span
            className={`auction-status-badge status-${product.status.toLowerCase()}`}
          >
            {getStatusLabel(product.status)}
          </span>
        </div>
      </div>

      <div className="product-card-content">
        <h3 title={product.title}>{product.title}</h3>

        <p className="product-description">
          {product.description}
        </p>

        <div className="product-price">
          <span>{isLive ? "현재가" : "종료 시 가격"}: </span>
          <strong>
            {product.currentPrice.toLocaleString()}원
          </strong>
        </div>

        <div className="product-end-time product-date-info">
          <div>
            <span>시작:</span>
            <time dateTime={product.startAt}>
              {formatDateTime(product.startAt)}
            </time>
          </div>

          <div>
            <span>마감:</span>
            <time dateTime={product.endAt}>
              {formatDateTime(product.endAt)}
            </time>
          </div>
        </div>

        {isLive && <AuctionCountdown endAt={product.endAt} />}

        <Link
          to={`/products/${product.id}`}
          className={`detail-button ${isLive ? "" : "detail-button-secondary"}`}
        >
          {isLive ? "경매 참여" : "상세 보기"}
          <span aria-hidden="true"> →</span>
        </Link>
      </div>
    </article>
  );
}

export default ProductCard;
