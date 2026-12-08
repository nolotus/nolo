import React from "react";
import * as stylex from "@stylexjs/stylex";
import { NavLink } from "app-contracts/routing";
import Avatar from "render/web/ui/Avatar";
import { spotCardStyles } from "./spotCard.styles";

export const SpotCard = ({ data }: { data: any }) => {
  return (
    <NavLink to={`/${data.id}`} {...stylex.props(spotCardStyles.card)}>
      <div {...stylex.props(spotCardStyles.imageBox)}>
        {data.image ? (
          <img
            src={data.image}
            alt={data.title}
            loading="lazy"
            {...stylex.props(spotCardStyles.image)}
            onError={(e) => {
              (e.target as HTMLImageElement).src = "默认图片URL";
            }}
          />
        ) : (
          <div {...stylex.props(spotCardStyles.imagePlaceholder)} />
        )}
      </div>

      <div {...stylex.props(spotCardStyles.content)}>
        <div {...stylex.props(spotCardStyles.header)}>
          <h3 {...stylex.props(spotCardStyles.title)} title={data.title}>
            {data.title}
          </h3>

          <div {...stylex.props(spotCardStyles.creatorWrapper)}>
            <Avatar
              name={data.creator || "user"}
              className={stylex.props(spotCardStyles.avatar).className}
            />
            <p
              {...stylex.props(spotCardStyles.creator)}
              title={data.creator || "未知"}
            >
              {data.creator || "未知"}
            </p>
          </div>
        </div>
      </div>
    </NavLink>
  );
};
