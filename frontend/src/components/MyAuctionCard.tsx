import { Link } from "react-router-dom";
import type { Product } from "../data/products";
import { getStatusLabel, LIVE_STATUSES } from "../data/productStatus";
import { formatDateTime } from "../utils/formatDateTime";

interface MyAuctionCardProps {
  product: Product;
  now: number;
  priceLabel?: string;
}

function formatRemainingTime(endAt: string, now: number): string {
  const remainingSeconds = Math.max(
    0,
    Math.ceil((new Date(endAt).getTime() - now) / 1000)
  );

  const hours = Math.floor(remainingSeconds / 3600);
  const minutes = Math.floor((remainingSeconds % 3600) / 60);
  const seconds = remainingSeconds % 60;

  return [hours, minutes, seconds]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function MyAuctionCard({
  product,
  now,
  priceLabel = "현재가",
}: MyAuctionCardProps) {
  const isLive = LIVE_STATUSES.includes(product.status);

  const remainingSeconds = Math.max(
    0,
    Math.ceil((new Date(product.endAt).getTime() - now) / 1000)
  );

  const isUrgent = isLive && remainingSeconds <= 60;

  return (
    <li className="auction-card my-auction-card">
      <Link
        to={`/products/${product.id}`}
        className="my-auction-card-link"
      >
        <div className="my-auction-card-media">
          {product.imageUrl ? (
            <img
              src={product.imageUrl}
              alt={product.title}
              className="auction-card-image"
              loading="lazy"
            />
          ) : (
            <div className="auction-card-image-placeholder">
              <svg
                width="28"
                height="28"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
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
        </div>

        <div className="my-auction-card-info">
          <h3 title={product.title}>{product.title}</h3>

          <p className="my-auction-card-price">
            {priceLabel}:{" "}
            <strong>
              {product.currentPrice.toLocaleString()}원
            </strong>
          </p>

          {product.status === "PENDING" && (
            <p className="my-auction-card-date">
              시작 시각:{" "}
              <time dateTime={product.startAt}>
                {formatDateTime(product.startAt)}
              </time>
            </p>
          )}

          <p className="my-auction-card-date">
            마감 시각:{" "}
            <time dateTime={product.endAt}>
              {formatDateTime(product.endAt)}
            </time>
          </p>
        </div>

        <div className="my-auction-card-meta">
          <span
            className={`auction-status-badge status-${product.status.toLowerCase()}`}
          >
            {getStatusLabel(product.status)}
          </span>

          {isLive && (
            <div
              className={`my-auction-card-countdown ${
                isUrgent ? "is-urgent" : ""
              }`}
            >
              <span>남은 시간:</span>
              <strong>
                {formatRemainingTime(product.endAt, now)}
              </strong>
            </div>
          )}

          {isUrgent && remainingSeconds > 0 && (
            <span className="my-auction-urgent-label">
              마감 임박
            </span>
          )}
        </div>

        <svg
          className="my-auction-card-arrow"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m9 18 6-6-6-6" />
        </svg>
      </Link>
    </li>
  );
}

export default MyAuctionCard;