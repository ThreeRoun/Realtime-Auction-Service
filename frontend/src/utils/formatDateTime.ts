export function formatDateTime(
  value: string | null | undefined
): string {
  if (!value) {
    return "정보 없음";
  }

  const date = new Date(value);

  if (!Number.isFinite(date.getTime())) {
    return "정보 없음";
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");

  return `${year}.${month}.${day} ${hours}:${minutes}`;
}