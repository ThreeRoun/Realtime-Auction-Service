import { useEffect, useState } from "react";
import { jwtDecode } from "jwt-decode";
import { getUserProfile, type UserProfile } from "../api/auth";
import { getMyProducts } from "../api/products";
import type { Product } from "../data/products";
import MyAuctionCard from "../components/MyAuctionCard";
import AuctionTabs, { type AuctionTab } from "../components/AuctionTabs";
import { LIVE_STATUSES } from "../data/productStatus";

interface JwtPayload {
  sub: string;
}

function MyPage() {
  const [now, setNow] = useState(() => Date.now());
  const [activeTab, setActiveTab] = useState<AuctionTab>("active");

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, []);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [registeredAuctions, setRegisteredAuctions] = useState<Product[]>([]);
  const [participatedAuctions, setParticipatedAuctions] = useState<Product[]>([]);
  const [wonAuctions, setWonAuctions] = useState<Product[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [auctionsLoading, setAuctionsLoading] = useState(true);
  const [auctionsError, setAuctionsError] = useState("");

  useEffect(() => {
    const loadProfile = async () => {
      try {
        const token = localStorage.getItem("accessToken");

        if (!token) {
          throw new Error("로그인이 필요합니다.");
        }

        const decoded = jwtDecode<JwtPayload>(token);
        const profile = await getUserProfile(decoded.sub);

        setUser(profile);

        const [registered, participated] = await Promise.all([
          getMyProducts(decoded.sub, "registered"),
          getMyProducts(decoded.sub, "participated"),
        ]);

        setRegisteredAuctions(registered);
        setParticipatedAuctions(participated);
        const won = participated.filter(
          (product) => product.winnerId === decoded.sub
        );

        setWonAuctions(won);
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "정보를 불러오지 못했습니다.";

        setError(message);
        setAuctionsError(message);
      } finally {
        setLoading(false);
        setAuctionsLoading(false);
      }
    };

    void loadProfile();
  }, []);

  const activeAuctions = participatedAuctions.filter(
    (product) => LIVE_STATUSES.includes(product.status)
  );

  const endedAuctions = participatedAuctions.filter(
    (product) =>
      ["SOLD", "UNSOLD", "COMPLETED", "CANCELLED"].includes(product.status)
  );

  const displayedAuctions =
    activeTab === "active" ? activeAuctions : endedAuctions;

  const totalCredit = user?.credit ?? 0;
  const availableCredit = user?.availableCredit;

  const hasCreditBreakdown =
    user !== null &&
    typeof availableCredit === "number" &&
    Number.isFinite(availableCredit) &&
    availableCredit >= 0 &&
    availableCredit <= totalCredit;

  const lockedCredit =
    hasCreditBreakdown && availableCredit !== undefined
      ? totalCredit - availableCredit
      : null;

  const availablePercent =
    hasCreditBreakdown &&
    availableCredit !== undefined &&
    totalCredit > 0
      ? (availableCredit / totalCredit) * 100
      : 0;

  const lockedPercent =
    hasCreditBreakdown && totalCredit > 0
      ? 100 - availablePercent
      : 0;

  const formatCredit = (credit: number) =>
    `${credit.toLocaleString("ko-KR")}원`;

  const formatPercent = (percent: number) =>
    `${Number(percent.toFixed(1))}%`;

  return (
    <main className="page-container mypage-page">
      <section className="page-header">
        <h1>마이페이지</h1>
        <p>내 정보와 경매 참여 현황을 확인할 수 있습니다.</p>
      </section>

            <section className="mypage-profile">
        {loading && (
          <p className="mypage-message">
            사용자 정보를 불러오는 중입니다.
          </p>
        )}

        {error && (
          <p className="mypage-error" role="alert">
            {error}
          </p>
        )}

        {user && (
          <>
            <div className="mypage-welcome">
              <div className="mypage-avatar" aria-hidden="true">
                <svg
                  width="32"
                  height="32"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="8" r="4" />
                  <path d="M4 21v-2a8 8 0 0 1 16 0v2" />
                </svg>
              </div>

              <div className="mypage-welcome-info">
                <h2>{user.username}님, 안녕하세요!</h2>
                <p>나의 경매 활동을 한눈에 확인하세요.</p>
                <span className="mypage-email">{user.email}</span>
              </div>
            </div>

            <div className="mypage-credit-grid">
              <div className="mypage-credit-card">
                <div
                  className="mypage-credit-icon"
                  aria-hidden="true"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <ellipse cx="12" cy="5" rx="8" ry="3" />
                    <path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5" />
                    <path d="M4 12v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7" />
                  </svg>
                </div>

                <div className="mypage-credit-content">
                  <span>보유 크레딧</span>
                  <strong>{formatCredit(totalCredit)}</strong>
                </div>
              </div>

              <div className="mypage-credit-card is-available">
                <div
                  className="mypage-credit-icon"
                  aria-hidden="true"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="3" y="5" width="18" height="15" rx="3" />
                    <path d="M3 8V6a3 3 0 0 1 3-3h12" />
                    <path d="M21 11h-5a2 2 0 0 0 0 4h5" />
                  </svg>
                </div>

                <div className="mypage-credit-content">
                  <span>사용 가능 크레딧</span>
                  <strong>
                    {hasCreditBreakdown &&
                    availableCredit !== undefined
                      ? formatCredit(availableCredit)
                      : "조회 불가"}
                  </strong>
                </div>
              </div>

              <div className="mypage-credit-card is-locked">
                <div
                  className="mypage-credit-icon"
                  aria-hidden="true"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="5" y="10" width="14" height="11" rx="2" />
                    <path d="M8 10V7a4 4 0 0 1 8 0v3" />
                    <path d="M12 14v3" />
                  </svg>
                </div>

                <div className="mypage-credit-content">
                  <span>입찰 잠금 크레딧</span>
                  <strong>
                    {lockedCredit !== null
                      ? formatCredit(lockedCredit)
                      : "조회 불가"}
                  </strong>
                </div>
              </div>
            </div>

            <div className="mypage-credit-usage">
              <h2>크레딧 사용 현황</h2>

              {!hasCreditBreakdown ? (
                <p className="mypage-credit-unavailable">
                  사용 가능 크레딧 정보를 불러올 수 없습니다.
                </p>
              ) : totalCredit === 0 ? (
                <p className="mypage-credit-unavailable">
                  현재 보유 중인 크레딧이 없습니다.
                </p>
              ) : (
                <>
                  <div
                    className="mypage-credit-bar"
                    role="img"
                    aria-label={`사용 가능 크레딧 ${formatPercent(
                      availablePercent
                    )}, 입찰 잠금 크레딧 ${formatPercent(
                      lockedPercent
                    )}`}
                  >
                    <div
                      className="mypage-credit-bar-available"
                      style={{ width: `${availablePercent}%` }}
                    >
                      {availablePercent >= 20 && (
                        <span>
                          사용 가능 {formatPercent(availablePercent)}
                        </span>
                      )}
                    </div>

                    <div
                      className="mypage-credit-bar-locked"
                      style={{ width: `${lockedPercent}%` }}
                    >
                      {lockedPercent >= 20 && (
                        <span>
                          잠금 {formatPercent(lockedPercent)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mypage-credit-legend">
                    <span>
                      <i
                        className="credit-dot is-available"
                        aria-hidden="true"
                      />
                      사용 가능 크레딧 (
                      {formatPercent(availablePercent)})
                    </span>

                    <span>
                      <i
                        className="credit-dot is-locked"
                        aria-hidden="true"
                      />
                      입찰 잠금 크레딧 (
                      {formatPercent(lockedPercent)})
                    </span>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </section>

      <section className="mypage-auctions">
        <div className="mypage-section-heading">
          <h2>참여 중인 경매</h2>
          {!auctionsLoading && !auctionsError && (
            <span className="mypage-section-count">
              총 {participatedAuctions.length}개
            </span>
          )}
        </div>

        <AuctionTabs
          activeTab={activeTab}
          onTabChange={setActiveTab}
          activeCount={activeAuctions.length}
          endedCount={endedAuctions.length}
        />

        {auctionsLoading ? (
          <p>경매 목록을 불러오는 중입니다.</p>
        ) : auctionsError ? (
          <p role="alert">{auctionsError}</p>
        ) : displayedAuctions.length === 0 ? (
          <div className="mypage-empty">
            {activeTab === "active"
              ? "현재 참여 중인 경매가 없습니다."
              : "종료된 경매가 없습니다."}
          </div>
        ) : (
          <ul className="mypage-auction-list">
            {displayedAuctions.map((product) => (
              <MyAuctionCard key={product.id} product={product} now={now} />
            ))}
          </ul>
        )}
      </section>

      <section className="mypage-auctions">
        <div className="mypage-section-heading">
          <h2>내가 등록한 경매</h2>
          {!auctionsLoading && !auctionsError && (
            <span className="mypage-section-count">
              총 {registeredAuctions.length}개
            </span>
          )}
        </div>

        {auctionsLoading ? (
          <p>경매 목록을 불러오는 중입니다.</p>
        ) : auctionsError ? (
          <p role="alert">{auctionsError}</p>
        ) : registeredAuctions.length === 0 ? (
          <div className="mypage-empty">등록한 경매가 없습니다.</div>
        ) : (
          <ul className="mypage-auction-list">
            {registeredAuctions.map((product) => (
              <MyAuctionCard key={product.id} product={product} now={now} />
            ))}
          </ul>
        )}
      </section>

      <section className="mypage-auctions">
        <div className="mypage-section-heading">
          <h2>내가 낙찰받은 경매</h2>
          {!auctionsLoading && !auctionsError && (
            <span className="mypage-section-count">
              총 {wonAuctions.length}개
            </span>
          )}
        </div>

        {auctionsLoading ? (
          <p>경매 목록을 불러오는 중입니다.</p>
        ) : auctionsError ? (
          <p role="alert">{auctionsError}</p>
        ) : wonAuctions.length === 0 ? (
          <div className="mypage-empty">낙찰받은 경매가 없습니다.</div>
        ) : (
          <ul className="mypage-auction-list">
            {wonAuctions.map((product) => (
              <MyAuctionCard key={product.id} product={product} now={now} priceLabel="낙찰가" />
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

export default MyPage;
