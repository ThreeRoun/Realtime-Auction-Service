import { useEffect, useRef, useState } from "react";
import { jwtDecode } from "jwt-decode";
import { getMyProducts, getProductById } from "../api/products";
import { connectLobbySocket } from "../websocket/auctionSocket";

interface JwtPayload {
  sub: string;
}

function getLoggedInUserId(): string | null {
  const token = localStorage.getItem("accessToken");

  if (!token) {
    return null;
  }

  try {
    const decoded = jwtDecode<JwtPayload>(token);
    return decoded.sub;
  } catch {
    return null;
  }
}

function AuctionNotification() {
  const [notification, setNotification] = useState<{
    productId: string;
    finalPrice: number | null;
    isSeller: boolean;
    isParticipant: boolean;
    isWinner: boolean;
  } | null>(null);
  const processedAuctionIds = useRef<Set<string>>(new Set());
  useEffect(() => {
    const connection = connectLobbySocket({
      onEvent: (data) => {
        if (data.event !== "auction_closed") {
          return;
        }

        const productId = String(data.product_id);

        const userId = getLoggedInUserId();

        if (!userId) {
          return;
        }

        if (processedAuctionIds.current.has(productId)) {
          return;
        }

        processedAuctionIds.current.add(productId);

        const checkRelatedAuction = async () => {
          try {
            const results = await Promise.allSettled([
              getMyProducts(userId, "registered"),
              getMyProducts(userId, "participated"),
              getProductById(productId),
            ] as const);

        const [registeredResult, participatedResult, productResult] = results;

if (results.every((result) => result.status === "rejected")) {
  throw new Error("모든 경매 정보 조회에 실패했습니다.");
}

const registered =
  registeredResult.status === "fulfilled"
    ? registeredResult.value
    : [];

const participated =
  participatedResult.status === "fulfilled"
    ? participatedResult.value
    : [];

const latestProduct =
  productResult.status === "fulfilled"
    ? productResult.value
    : null;

            const isSeller = registered.some(
              (product) => String(product.id) === String(data.product_id)
            );

            const isParticipant = participated.some(
              (product) => String(product.id) === String(data.product_id)
            );

            const isWinner = latestProduct?.winnerId === userId;

            if (isSeller || isParticipant || isWinner) {
              setNotification({
                productId: data.product_id,
                finalPrice: data.final_price,
                isSeller,
                isParticipant,
                isWinner,
              });
            } else if (results.some((result) => result.status === "rejected")) {
              processedAuctionIds.current.delete(productId);
            }
          } catch (error) {
            processedAuctionIds.current.delete(productId);
            console.error("경매 알림 대상 확인 실패:", error);
          }
        };

        void checkRelatedAuction();
      },
    });

    return () => {
      connection.close();
    };
  }, []);

  if (!notification) {
    return null;
  }

  const notificationType = notification.isWinner
    ? "winner"
    : notification.isSeller
      ? "seller"
      : "participant";

  return (
    <div
      role="alertdialog"
      aria-labelledby="auction-notification-title"
      aria-describedby="auction-notification-description"
      className={`auction-notification auction-notification--${notificationType}`}
    >
      <div className="auction-notification-header">
        <div
          className="auction-notification-icon"
          aria-hidden="true"
        >
          {notification.isWinner ? (
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M8 21h8" />
              <path d="M12 17v4" />
              <path d="M7 4h10v7a5 5 0 0 1-10 0V4Z" />
              <path d="M7 6H4v2a4 4 0 0 0 4 4" />
              <path d="M17 6h3v2a4 4 0 0 1-4 4" />
            </svg>
          ) : notification.isSeller ? (
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <path d="m8 12 3 3 5-6" />
            </svg>
          ) : (
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
              <path d="M10 21h4" />
            </svg>
          )}
        </div>

        <div className="auction-notification-heading">
          <span className="auction-notification-label">
            경매 종료 알림
          </span>

          <h3 id="auction-notification-title">
            {notification.isWinner
              ? "축하합니다!"
              : "경매가 종료되었습니다."}
          </h3>
        </div>

        <button
          type="button"
          className="auction-notification-close-icon"
          aria-label="경매 종료 알림 닫기"
          onClick={() => setNotification(null)}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </div>

      <p
        id="auction-notification-description"
        className="auction-notification-description"
      >
        {notification.isWinner
          ? "경매에 성공적으로 낙찰되었습니다."
          : notification.isSeller
            ? "등록하신 경매가 종료되었습니다."
            : "참여하신 경매가 종료되었습니다."}
      </p>

      <div className="auction-notification-price">
        <span>최종 낙찰가</span>

        <strong>
          {notification.finalPrice !== null
            ? `${notification.finalPrice.toLocaleString()}원`
            : "낙찰자 없음"}
        </strong>
      </div>

      <div className="auction-notification-actions">
        <a
          className="auction-notification-link"
          href={`/products/${notification.productId}`}
        >
          경매 확인하기
        </a>

        <button
          type="button"
          className="auction-notification-close-button"
          onClick={() => setNotification(null)}
        >
          닫기
        </button>
      </div>
    </div>
  );
}

export default AuctionNotification;