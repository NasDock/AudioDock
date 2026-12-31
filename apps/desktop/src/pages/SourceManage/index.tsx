import { RightOutlined } from "@ant-design/icons";
import { TrackingEvent as TE, TrackingFeature as TF } from "@soundx/services";
import { useTranslation } from "react-i18next";
import { AUDIOBOOKSHELF_LOGO, FNOS_LOGO, SOURCE_LABELS, SOURCEMAP, SOURCETIPSMAP, UGREEN_LOGO, ZSPACE_LOGO } from "../../constants/sources";
import { Card, Flex, theme, Typography } from "antd";
import React, { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { trackEvent } from "../../services/tracking";
import emby from "../../assets/emby.png";
import logo from "../../assets/logo.png";
import subsonic from "../../assets/subsonic.png";
import styles from "./index.module.less";

const { Title, Text } = Typography;

const SourceManage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { token: themeToken } = theme.useToken();
  const openReportedRef = useRef(false);

  useEffect(() => {
    if (openReportedRef.current) return;
    openReportedRef.current = true;
    trackEvent({ feature: TF.SOURCE, eventName: TE.SOURCE_MANAGE_OPEN });
  }, []);

  const getLogo = (key: string) => {
    switch (key) {
      case "Emby":
        return emby;
      case "Subsonic":
        return subsonic;
      case "Feiniu":
        return FNOS_LOGO;
      case "UGreen":
        return UGREEN_LOGO;
      case "ZSpace":
        return ZSPACE_LOGO;
      case "Audiobookshelf":
        return AUDIOBOOKSHELF_LOGO;
      default:
        return logo;
    }
  };

  const handleSelect = (key: string) => {
    navigate(`/login?type=${key}`, { state: { type: key } });
  };

  return (
    <div className={styles.container}>
      <div className={styles.content}>
        <div className={styles.header}>
          <img src={logo} className={styles.appLogo} alt="Logo" />
          <Title style={{ margin: 0 }} level={4}>
            {t('sourceManage.selectType')}
          </Title>
          <Text type="secondary">{t("sourceManage.selectServerType")}</Text>
        </div>

        <div className={styles.grid}>
          {Object.keys(SOURCEMAP).map((key) => {
            const isDisabled = false;
            return (
              <Card
                key={key}
                hoverable={!isDisabled}
                className={`${styles.card} ${isDisabled ? styles.disabled : ""}`}
                onClick={() => !isDisabled && handleSelect(key)}
                bodyStyle={{ padding: 16 }}
              >
                <Flex align="center" justify="space-between">
                  <Flex align="center" gap={16}>
                    <img
                      src={getLogo(key)}
                      className={styles.cardIcon}
                      alt={key}
                    />
                    <Flex vertical align="flex-start">
                      <Text strong style={{ fontSize: 16 }}>
                        {SOURCE_LABELS[key] || key}
                      </Text>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {SOURCETIPSMAP[key as keyof typeof SOURCETIPSMAP]}
                      </Text>
                    </Flex>
                  </Flex>
                  <RightOutlined
                    style={{ color: themeToken.colorTextQuaternary }}
                  />
                </Flex>
              </Card>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default SourceManage;
