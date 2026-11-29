import { useEffect, useState } from "react";

interface AuctionCountdownProps {
  endAt: string;
}

const URGENT_SECONDS = 5 * 60;

function getRemainingSeconds(endAt: string) {
  const remaining = new Date(endAt).getTime() - Date.now();

  if (!Number.isFinite(remaining)) {
    return null;
  }

  return Math.max(0, Math.ceil(remaining / 1000));
}

function formatRemainingTime(totalSeconds: number) {
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const time = [hours, minutes, seconds]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");

  return days > 0 ? `${days}일 ${time}` : time;
}

function AuctionCountdown({ endAt }: AuctionCountdownProps) {
  const [remainingSeconds, setRemainingSeconds] = useState(
    () => getRemainingSeconds(endAt)
  );

  useEffect(() => {
    const updateRemainingTime = () => {
      setRemainingSeconds(getRemainingSeconds(endAt));
    };

    updateRemainingTime();

    const intervalId = window.setInterval(
      updateRemainingTime,
      1000
    );

    return () => {
      window.clearInterval(intervalId);
    };
  }, [endAt]);

  const isUrgent =
    remainingSeconds !== null &&
    remainingSeconds > 0 &&
    remainingSeconds <= URGENT_SECONDS;

  return (
    <div
      className={`product-end-time auction-countdown ${
        isUrgent ? "countdown-urgent" : ""
      }`}
    >
      <span className="countdown-label">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>

        {isUrgent ? "마감 임박" : "남은 시간"}
      </span>

      <strong className="countdown-value">
        {remainingSeconds === null
          ? "마감 시간 정보 없음"
          : remainingSeconds === 0
            ? "경매 마감"
            : formatRemainingTime(remainingSeconds)}
      </strong>
    </div>
  );
}

export default AuctionCountdown;
