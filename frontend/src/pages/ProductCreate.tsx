import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { createProduct, uploadProductImage } from "../api/products";

function ProductCreate() {
  const [isLoggedIn, setIsLoggedIn] = useState(
    () => Boolean(localStorage.getItem("accessToken"))
  );

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [startingPrice, setStartingPrice] = useState("");
  const [bidUnit, setBidUnit] = useState("");
  const [endDate, setEndDate] = useState("");
  const [endTime, setEndTime] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [imageError, setImageError] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdProductId, setCreatedProductId] = useState<string | null>(
    null
  );

  const imageInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const syncAuth = () => {
      setIsLoggedIn(
        Boolean(localStorage.getItem("accessToken"))
      );
    };

    window.addEventListener("auth-change", syncAuth);
    window.addEventListener("storage", syncAuth);

    return () => {
      window.removeEventListener("auth-change", syncAuth);
      window.removeEventListener("storage", syncAuth);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const handleImageChange = (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0] ?? null;

    setImageError("");

    if (!file) {
      setImage(null);
      setPreviewUrl("");
      return;
    }

    if (
      !["image/jpeg", "image/png", "image/webp"].includes(file.type)
    ) {
      setImageError("JPEG, PNG, WEBP 형식의 이미지만 등록할 수 있습니다.");
      event.target.value = "";
      setImage(null);
      setPreviewUrl("");
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setImageError("이미지 크기는 5MB 이하여야 합니다.");
      event.target.value = "";
      setImage(null);
      setPreviewUrl("");
      return;
    }

  setImage(file);
  setPreviewUrl(URL.createObjectURL(file));
};

  const handleRemoveImage = () => {
    setImage(null);
    setPreviewUrl("");
    setImageError("");

    if (imageInputRef.current) {
      imageInputRef.current.value = "";
    }
  };

  const handleSubmit = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();

    if (!localStorage.getItem("accessToken")) {
      setIsLoggedIn(false);
      return;
    }

    if (isSubmitting || createdProductId !== null) {
      return;
    }

    setErrorMessage("");
    setSuccessMessage("");
    setIsSubmitting(true);

    try {
      const product = await createProduct({
        title,
        description,
        startingPrice: Number(startingPrice),
        bidUnit: Number(bidUnit),
        endAt: `${endDate}T${endTime}`,
      });

      setCreatedProductId(product.id);

      if (image) {
        try {
          await uploadProductImage(product.id, image);
        } catch (error) {
          setErrorMessage(
            `상품은 등록되었지만 이미지 업로드에 실패했습니다. ${
              error instanceof Error ? error.message : ""
            }`
          );
          return;
        }
      }

      setSuccessMessage("상품이 성공적으로 등록되었습니다.");
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "상품 등록 중 오류가 발생했습니다."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const isFormDisabled =
    !isLoggedIn || isSubmitting || createdProductId !== null;

  return (
    <main className="page-container product-create-page">
      <section className="page-header">
        <h1>상품 등록</h1>
        <p>경매에 등록할 상품 정보와 경매 조건을 입력해 주세요.</p>
      </section>

      {!isLoggedIn && (
        <p className="mypage-error" role="alert">
          로그인이 필요합니다.
        </p>
      )}

      <form
        className="create-form product-create-form"
        onSubmit={handleSubmit}
      >
        <fieldset
          className="create-fields"
          disabled={isFormDisabled}
        >
          {/* 상품 이미지 */}
          <section className="create-section">
            <div className="create-section-heading">
              <h2>상품 이미지</h2>
              <span className="create-optional">선택</span>
            </div>

            <p className="create-section-description">
              상품의 모습을 보여주는 이미지를 등록해 주세요.
            </p>

            <div className="create-image-upload">
              {image && previewUrl ? (
                <div className="create-image-preview">
                  <img src={previewUrl} alt="상품 이미지 미리보기" />

                  <div className="create-image-preview-info">
                    <strong>{image.name}</strong>
                    <span>
                      {(image.size / 1024 / 1024).toFixed(2)} MB
                    </span>

                    <button
                      type="button"
                      className="create-remove-image"
                      onClick={handleRemoveImage}
                    >
                      이미지 제거
                    </button>
                  </div>
                </div>
              ) : (
                <div className="create-image-placeholder">
                  <svg
                    width="40"
                    height="40"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect
                      x="3"
                      y="3"
                      width="18"
                      height="18"
                      rx="3"
                    />
                    <circle cx="8.5" cy="8.5" r="1.5" />
                    <path d="m21 15-5-5L5 21" />
                  </svg>

                  <strong>상품 이미지를 등록해 주세요</strong>
                  <span>JPEG, PNG, WEBP · 최대 5MB · 1장</span>
                </div>
              )}

              <input
                ref={imageInputRef}
                id="image"
                className="create-file-input"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleImageChange}
              />

              <button
                type="button"
                className="create-image-select"
                onClick={() => imageInputRef.current?.click()}
              >
                {image ? "이미지 변경" : "이미지 선택"}
              </button>
            </div>

            {imageError && (
              <p className="create-error" role="alert">
                {imageError}
              </p>
            )}
          </section>

          {/* 상품 정보 */}
          <section className="create-section">
            <div className="create-section-heading">
              <h2>상품 정보</h2>
            </div>

            <p className="create-section-description">
              입찰자가 상품을 이해할 수 있도록 정보를 입력해 주세요.
            </p>

            <div className="create-field">
              <label htmlFor="title">
                상품명 <span className="create-required">*</span>
              </label>

              <input
                id="title"
                type="text"
                placeholder="상품명을 입력하세요."
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                required
              />
            </div>

            <div className="create-field">
              <label htmlFor="description">
                상품 설명 <span className="create-required">*</span>
              </label>

              <textarea
                id="description"
                placeholder="상품의 상태, 특징, 구성품 등을 자세히 입력하세요."
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                required
              />
            </div>
          </section>

          {/* 경매 설정 */}
          <section className="create-section">
            <div className="create-section-heading">
              <h2>경매 설정</h2>
            </div>

            <p className="create-section-description">
              경매 시작 가격과 입찰 조건, 마감 시각을 설정해 주세요.
            </p>

            <div className="create-price-grid">
              <div className="create-field">
                <label htmlFor="startingPrice">
                  시작 가격 <span className="create-required">*</span>
                </label>

                <div className="create-input-unit">
                  <input
                    id="startingPrice"
                    type="number"
                    min="0"
                    placeholder="0"
                    value={startingPrice}
                    onChange={(event) =>
                      setStartingPrice(event.target.value)
                    }
                    required
                  />
                  <span>원</span>
                </div>

                <small>경매가 시작되는 최초 가격입니다.</small>
              </div>

              <div className="create-field">
                <label htmlFor="bidUnit">
                  최소 입찰 단위{" "}
                  <span className="create-required">*</span>
                </label>

                <div className="create-input-unit">
                  <input
                    id="bidUnit"
                    type="number"
                    min="1"
                    placeholder="1,000"
                    value={bidUnit}
                    onChange={(event) =>
                      setBidUnit(event.target.value)
                    }
                    required
                  />
                  <span>원</span>
                </div>

                <small>입찰 시 최소로 올려야 하는 금액입니다.</small>
              </div>
            </div>

            <div className="create-deadline">
              <div className="create-deadline-heading">
                경매 마감 시각{" "}
                <span className="create-required">*</span>
              </div>

              <div className="create-deadline-grid">
                <div className="create-field">
                  <label htmlFor="endDate">마감 날짜</label>

                  <input
                    id="endDate"
                    type="date"
                    value={endDate}
                    onChange={(event) => setEndDate(event.target.value)}
                    required
                  />
                </div>

                <div className="create-field">
                  <label htmlFor="endTime">마감 시간</label>

                  <input
                    id="endTime"
                    type="time"
                    value={endTime}
                    onChange={(event) => setEndTime(event.target.value)}
                    required
                  />
                </div>
              </div>

              <small className="create-deadline-help">
                경매가 종료될 날짜와 시간을 선택해 주세요.
              </small>

              <div className="create-deadline-notice">
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 11v5" />
                  <path d="M12 8h.01" />
                </svg>

                <p>
                  경매 연장 조건 충족 시 마감 시각이 연장될 수 있습니다.
                </p>
              </div>
            </div>
          </section>
        </fieldset>

        {errorMessage && (
          <p className="create-error" role="alert">
            {errorMessage}
          </p>
        )}

        {successMessage && (
          <p className="create-success" role="status">
            {successMessage}
          </p>
        )}

        {createdProductId !== null ? (
          <div className="create-actions">
            <Link to="/" className="create-cancel">
              상품 목록
            </Link>

            <Link
              to={`/products/${createdProductId}`}
              className="create-submit"
            >
              등록한 상품 보기
            </Link>
          </div>
        ) : (
          <div className="create-actions">
            <Link to="/" className="create-cancel">
              취소
            </Link>

            <button
              type="submit"
              className="create-submit"
              disabled={isFormDisabled}
            >
              {isSubmitting ? "등록 중..." : "상품 등록"}
            </button>
          </div>
        )}
      </form>
    </main>
  );
}

export default ProductCreate;