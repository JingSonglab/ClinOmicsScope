import React, { useState } from 'react';
import { Typography, Divider, Tag, Card, Collapse, Button, Space } from 'antd';
import { DownloadOutlined, QuestionCircleOutlined } from '@ant-design/icons';
import DocLayout from '../../components/DocLayout';

const { Title, Text, Paragraph } = Typography;

const GUIDE_PDF = '/clinomicscope/docs/analysis-user-guide.pdf';
const GUIDE_PDF_ZH = '/clinomicscope/docs/analysis-user-guide.zh-CN.pdf';

/** Two PDF editions of the same guide (English + Simplified Chinese). */
const PdfButton = () => (
  <Space size={8} wrap style={{ margin: '4px 0 12px' }}>
    <Button
      type="primary" size="small" icon={<DownloadOutlined />}
      onClick={() => window.open(GUIDE_PDF, '_blank', 'noopener,noreferrer')}
    >
      Download the illustrated PDF guide
    </Button>
    <Button
      size="small" icon={<DownloadOutlined />}
      onClick={() => window.open(GUIDE_PDF_ZH, '_blank', 'noopener,noreferrer')}
      title="Same guide in Simplified Chinese"
    >
      Chinese edition (PDF)
    </Button>
    <Button size="small" icon={<QuestionCircleOutlined />} onClick={() => window.open('/clinomicscope/analysis', '_blank', 'noopener,noreferrer')}>
      Open the Analysis page
    </Button>
  </Space>
);

/** Maps each tab/group anchor to the collapsible results group that contains it. */
const TAB_TO_GROUP: Record<string, string> = {
  'an-tab-bubble': 'an-res-core',
  'an-tab-boxplot': 'an-res-core',
  'an-tab-profile': 'an-res-core',
  'an-tab-heatmap': 'an-res-core',
  'an-tab-survival': 'an-res-survival',
  'an-tab-forest': 'an-res-survival',
  'an-tab-network': 'an-res-mech',
  'an-tab-association': 'an-res-mech',
  'an-tab-roc': 'an-res-mech',
  'an-tab-gsea': 'an-res-pathway',
  'an-tab-pathview': 'an-res-pathway',
  'an-tab-scrna': 'an-res-sc',
  'an-tab-spatial': 'an-res-sc',
  'an-tab-embedding': 'an-res-struct',
  'an-tab-sankey': 'an-res-struct',
};

/** Registered by DocsAnalysis so anchor navigation can expand a collapsed group first. */
let expandGroupRef: ((key: string) => void) | null = null;
let isGroupOpenRef: ((key: string) => boolean) | null = null;

const doScroll = (id: string) => {
  const el = document.getElementById(id);
  if (el) {
    const top = el.getBoundingClientRect().top + window.scrollY - 80;
    window.scrollTo({ top, behavior: 'smooth' });
  }
};

/** Smooth-scroll to an in-page anchor, expanding its (collapsed) results group first. */
const scrollToId = (id: string) => {
  const group = TAB_TO_GROUP[id];
  if (group && isGroupOpenRef && !isGroupOpenRef(group)) {
    expandGroupRef?.(group);
    setTimeout(() => doScroll(id), 300); // wait for the collapse expand animation
    return;
  }
  doScroll(id);
};

/** Anchor chip used at the top of each result group to jump between its tabs. */
const TabChip: React.FC<{ id: string; label: string }> = ({ id, label }) => (
  <a
    href={`#${id}`}
    onClick={(e) => { e.preventDefault(); scrollToId(id); }}
    style={{ margin: '0 8px 8px 0', display: 'inline-block', textDecoration: 'none' }}
  >
    <Tag style={{ cursor: 'pointer', fontSize: 12.5, borderRadius: 10 }}>{label}</Tag>
  </a>
);

/* ────────── Static UI mockups (non-functional, styled samples of the real controls) ────────── */

const shadowChip: React.CSSProperties = { border: '1px solid #d9d9d9', background: '#fff', color: '#374151', fontSize: 12, borderRadius: 6, boxShadow: '0 1px 2px rgba(0,0,0,0.04)' };

const UiSelect: React.FC<{ label?: string; value: string; width?: number; options?: string[] }> = ({ label, value, width = 168, options = [] }) => (
  <span title="Static style mockup (not functional)" style={{ ...shadowChip, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 8px', width, boxSizing: 'border-box', whiteSpace: 'nowrap', flex: 'none', cursor: 'default' }}>
    {label && <span style={{ color: '#8c8fa3', fontSize: 11, whiteSpace: 'nowrap', flex: 'none' }}>{label}</span>}
    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flexShrink: 1 }}>{value}</span>
    <span style={{ flex: 'none', marginLeft: 2, color: '#8c8fa3', fontSize: 9 }}>▾</span>
  </span>
);

const UiBtn: React.FC<{ children: React.ReactNode; primary?: boolean }> = ({ children, primary }) => (
  <span title="Static style mockup (not functional)" style={{ ...shadowChip, display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 10px', color: primary ? '#fff' : '#374151', background: primary ? '#1a5276' : '#fff', borderColor: primary ? '#1a5276' : '#d9d9d9', cursor: 'default' }}>
    {children}
    <span style={{ fontSize: 9, opacity: 0.7 }}>⬇</span>
  </span>
);

const UiTag: React.FC<{ color?: string; children: React.ReactNode }> = ({ color, children }) => (
  <span title="Static style mockup (not functional)" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 8px', borderRadius: 4, fontSize: 11.5, border: `1px solid ${color ? color + '66' : '#d9d9d9'}`, background: color ? color + '1a' : '#f5f6f8', color, whiteSpace: 'nowrap', flex: 'none' }}>{children}</span>
);

const UiHelpTip: React.FC = () => (
  <span title="Static style mockup (not functional)" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 15, height: 15, borderRadius: '50%', border: '1px solid #8c8fa3', color: '#8c8fa3', fontSize: 10, lineHeight: 1, cursor: 'default' }}>?</span>
);

const UiSwitch: React.FC<{ on?: boolean }> = ({ on }) => (
  <span title="Static style mockup (not functional)" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
    <span style={{ width: 26, height: 14, borderRadius: 7, background: on ? '#1a5276' : '#c9cdd6', position: 'relative', display: 'inline-block', cursor: 'default' }}>
      <span style={{ position: 'absolute', top: 2, left: on ? 12 : 2, width: 10, height: 10, borderRadius: '50%', background: '#fff', transition: 'none' }} />
    </span>
    <span style={{ fontSize: 11.5, color: '#374151' }}>{on ? 'on' : 'off'}</span>
  </span>
);

const UiCheckbox: React.FC<{ checked?: boolean }> = ({ checked }) => (
  <span title="Static style mockup (not functional)" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
    <span style={{ width: 13, height: 13, borderRadius: 3, border: '1px solid #1a5276', background: checked ? '#1a5276' : '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 10, lineHeight: 1, cursor: 'default' }}>{checked ? '✓' : ''}</span>
    <span style={{ fontSize: 11.5, color: '#374151' }}>{checked ? 'checked' : 'unchecked'}</span>
  </span>
);

const UiTab: React.FC<{ label: string; active?: boolean }> = ({ label, active }) => (
  <span title="Static style mockup (not functional)" style={{ display: 'inline-block', padding: '2px 10px', borderRadius: '6px 6px 0 0', fontSize: 12, border: '1px solid #e2e6ed', borderBottom: active ? '2px solid #1a5276' : '1px solid #e2e6ed', color: active ? '#1a5276' : '#8c8fa3', fontWeight: active ? 600 : 400, background: active ? '#f0f6fb' : '#fafbfc', whiteSpace: 'nowrap', flex: 'none', cursor: 'default' }}>{label}</span>
);

const UiLegendItem: React.FC<{ color: string; label: string }> = ({ color, label }) => (
  <span title="Static style mockup (not functional)" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: '#374151', marginRight: 8 }}>
    <span style={{ width: 9, height: 9, borderRadius: 2, background: color, display: 'inline-block' }} />
    {label}
  </span>
);

const UiPalette: React.FC = () => (
  <span title="Static style mockup (not functional)" style={{ ...shadowChip, display: 'inline-flex', alignItems: 'center', gap: 5, padding: '2px 8px', cursor: 'default' }}>
    <span style={{ display: 'inline-flex', gap: 2 }}>
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#1a5276' }} />
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#e67e22' }} />
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#27ae60' }} />
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#c0392b' }} />
      <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#8e44ad' }} />
    </span>
    <span style={{ fontSize: 11.5 }}>Default</span>
    <span style={{ color: '#8c8fa3', fontSize: 9 }}>▾</span>
  </span>
);

const UiRamp: React.FC<{ colors?: string[]; labels?: string[] }> = ({ colors = ['#1a5276', '#7fb3d8', '#f5f6f8', '#e67e22', '#c0392b'], labels = ['low', 'mid', 'high'] }) => (
  <span title="Static style mockup (not functional)" style={{ display: 'inline-flex', flexDirection: 'column', gap: 3, cursor: 'default' }}>
    <span style={{ display: 'inline-flex', height: 8, borderRadius: 3, overflow: 'hidden', border: '1px solid #d9d9d9' }}>
      {colors.map((c) => <span key={c} style={{ width: 20, background: c }} />)}
    </span>
    <span style={{ display: 'inline-flex', justifyContent: 'space-between', gap: 4, fontSize: 10.5, color: '#8c8fa3' }}>
      {labels.map((l) => <span key={l}>{l}</span>)}
    </span>
  </span>
);

const DocsAnalysis: React.FC = () => {

/** cBioPortal study catalog — accession → disease type (383 studies, cBioPortal Data Hub). */
const CBIO_STUDIES: [string, string][] = [
  ['paac_jhu_2014', 'Acinar Cell Carcinoma of the Pancreas'],
  ['paac_msk_jco_2023', 'Acinar Cell Carcinoma of the Pancreas'],
  ['mel_tsam_liang_2017', 'Acral Melanoma'],
  ['dlbcl_dfci_2018', 'Activated B-cell Type'],
  ['all_stjude_2016', 'Acute Lymphoid Leukemia'],
  ['aml_stjude_2024', 'Acute Myeloid Leukemia'],
  ['mds_mskcc_2020', 'Acute Myeloid Leukemia'],
  ['gbc_mskcc_2022', 'Adenocarcinoma of Gallbladder'],
  ['acbc_mskcc_2015', 'Adenoid Cystic Breast Cancer'],
  ['acc_2019', 'Adenoid Cystic Carcinoma'],
  ['acyc_fmi_2014', 'Adenoid Cystic Carcinoma'],
  ['acyc_jhu_2016', 'Adenoid Cystic Carcinoma'],
  ['acyc_mda_2015', 'Adenoid Cystic Carcinoma'],
  ['acyc_mgh_2016', 'Adenoid Cystic Carcinoma'],
  ['acyc_mskcc_2013', 'Adenoid Cystic Carcinoma'],
  ['acyc_sanger_2013', 'Adenoid Cystic Carcinoma'],
  ['hnc_mskcc_2016', 'Adenoid Cystic Carcinoma'],
  ['gbm_iatlas_prins_2019', 'Adult-Type Diffuse Glioma'],
  ['rms_msk_2023', 'Alveolar rhabdomyosarcoma'],
  ['soft_tissue_msk_2023', 'Alveolar Rhabdomyosarcoma'],
  ['aml_ohsu_2018', 'AML with Mutated NPM1'],
  ['aml_ohsu_2022', 'AML with mutated NPM1'],
  ['ampca_bcm_2016', 'Ampullary Carcinoma'],
  ['odg_msk_2017', 'Anaplastic Oligodendroglioma'],
  ['thyroid_gatci_2024', 'Anaplatic Thyroid Cancer'],
  ['mtnn_msk_2022', 'Angioimmunoblastic T-Cell Lymphoma'],
  ['angs_painter_2020', 'Angiosarcoma'],
  ['angs_painter_2025', 'Angiosarcoma'],
  ['angs_project_painter_2018', 'Angiosarcoma'],
  ['sarcoma_msk_2023', 'Angiosarcoma'],
  ['lgg_ucsf_2014', 'Astrocytoma'],
  ['asclc_msk_2024', 'Atypical Small Cell Lung Cancer'],
  ['all_stjude_2015', 'B-Cell Acute Lymphoid Leukemia'],
  ['all_stjude_2013', 'B-Lymphoblastic Leukemia/Lymphoma'],
  ['pptc_2019', 'B-Lymphoblastic Leukemia/Lymphoma'],
  ['bfn_duke_nus_2015', 'Benign Phyllodes Tumor of the Breast'],
  ['biliary_tract_summit_2022', 'Biliary Tract'],
  ['blca_msk_2025', 'Bladder Cancer'],
  ['blca_bcan_hcrn_2022', 'Bladder Cancer (urothelial)'],
  ['bladder_columbia_msk_2018', 'Bladder Urothelial Carcinoma'],
  ['bladder_msk_2023', 'Bladder Urothelial Carcinoma'],
  ['blca_bgi', 'Bladder Urothelial Carcinoma'],
  ['blca_cornell_2016', 'Bladder Urothelial Carcinoma'],
  ['blca_dfarber_mskcc_2014', 'Bladder Urothelial Carcinoma'],
  ['blca_iatlas_imvigor210_2017', 'Bladder Urothelial Carcinoma'],
  ['blca_msk_2024', 'Bladder Urothelial Carcinoma'],
  ['blca_mskcc_solit_2012', 'Bladder Urothelial Carcinoma'],
  ['blca_mskcc_solit_2014', 'Bladder Urothelial Carcinoma'],
  ['blca_nmibc_2017', 'Bladder Urothelial Carcinoma'],
  ['blca_pdx_msk_2025', 'Bladder Urothelial Carcinoma'],
  ['paired_bladder_2022', 'Bladder Urothelial Carcinoma'],
  ['brca_pareja_msk_2020', 'Breast'],
  ['brca_dldccc_2022', 'Breast Cancer'],
  ['brca_fuscc_2020', 'Breast Cancer'],
  ['brca_hta9_htan_2022', 'Breast Cancer'],
  ['brca_mbcproject_2022', 'Breast Cancer'],
  ['brca_msk_2025', 'Breast Cancer'],
  ['breast_msk_cfdna_2026', 'Breast Cancer (ctDNA)'],
  ['brca_aurora_2023', 'Breast Invasive Ductal Carcinoma'],
  ['brca_mapk_hp_msk_2021', 'Breast Invasive Ductal Carcinoma'],
  ['brca_mbcproject_wagle_2017', 'Breast Invasive Ductal Carcinoma'],
  ['brca_metabric', 'Breast Invasive Ductal Carcinoma'],
  ['brca_smc_2018', 'Breast Invasive Ductal Carcinoma'],
  ['breast_alpelisib_2020', 'Breast Invasive Ductal Carcinoma'],
  ['breast_ink4_msk_2021', 'Breast Invasive Ductal Carcinoma'],
  ['breast_msk_2018', 'Breast Invasive Ductal Carcinoma'],
  ['breast_msk_2025', 'Breast Invasive Ductal Carcinoma'],
  ['pog570_bcgsc_2020', 'Breast Invasive Ductal Carcinoma'],
  ['ilc_msk_2023', 'Breast Invasive Lobular Carcinoma'],
  ['mbn_sfu_2023', 'Burkitt Lymphoma'],
  ['nepc_wcm_2016', 'Castration-Resistant Prostate Cancer'],
  ['cervix_msk_2023', 'Cervical Squamous Cell Carcinoma'],
  ['chol_icgc_2017', 'Cholangiocarcinoma'],
  ['chol_nccs_2013', 'Cholangiocarcinoma'],
  ['chol_nus_2012', 'Cholangiocarcinoma'],
  ['kirc_bgi', 'Chromophobe Renal Cell Carcinoma'],
  ['cll_broad_2015', 'Chronic Lymphocytic Leukemia/Small Lymphocytic Lymphoma'],
  ['cll_broad_2022', 'Chronic Lymphocytic Leukemia/Small Lymphocytic Lymphoma'],
  ['cll_iuopa_2015', 'Chronic Lymphocytic Leukemia/Small Lymphocytic Lymphoma'],
  ['cllsll_icgc_2011', 'Chronic Lymphocytic Leukemia/Small Lymphocytic Lymphoma'],
  ['cllsll_msk_2026', 'Chronic Lymphocytic Leukemia/Small Lymphocytic Lymphoma'],
  ['lcll_broad_2013', 'Chronic Lymphocytic Leukemia/Small Lymphocytic Lymphoma'],
  ['chl_sccc_2023', 'Classical Hodgkin Lymphoma'],
  ['ccrcc_sjuh_2023', 'Clear Cell Renal Cell Carcinoma'],
  ['coad_caseccc_2015', 'Colon Adenocarcinoma'],
  ['coad_silu_2022', 'Colon Adenocarcinoma'],
  ['coadread_mskresistance_2022', 'Colon Adenocarcinoma'],
  ['crc_apc_impact_2020', 'Colon Adenocarcinoma'],
  ['crc_dd_2022', 'Colon Adenocarcinoma'],
  ['crc_eo_2020', 'Colon Adenocarcinoma'],
  ['crc_sysucc_2022', 'Colon Adenocarcinoma'],
  ['coadread_cass_2020', 'Colorectal Adenocarcinoma'],
  ['coadread_dfci_2016', 'Colorectal Adenocarcinoma'],
  ['coadread_genentech', 'Colorectal Adenocarcinoma'],
  ['coadread_mskcc', 'Colorectal Adenocarcinoma'],
  ['crc_hta8_htan_2024', 'Colorectal Adenocarcinoma'],
  ['crc_msk_2017', 'Colorectal Adenocarcinoma'],
  ['crc_nigerian_2020', 'Colorectal Adenocarcinoma'],
  ['crc_orion_2024', 'Colorectal Adenocarcinoma'],
  ['rectal_radiation_msk_2024', 'Colorectal Adenocarcinoma'],
  ['crc_hta11_htan_2021', 'Colorectal Cancer'],
  ['mel_mskimpact_2020', 'Cutaneous Melanoma'],
  ['skcm_broad', 'Cutaneous Melanoma'],
  ['skcm_dfci_2015', 'Cutaneous Melanoma'],
  ['skcm_mskcc_2014', 'Cutaneous Melanoma'],
  ['skcm_vanderbilt_mskcc_2015', 'Cutaneous Melanoma'],
  ['skcm_yale', 'Cutaneous Melanoma'],
  ['cscc_dfarber_2015', 'Cutaneous Squamous Cell Carcinoma'],
  ['cscc_hgsc_bcm_2014', 'Cutaneous Squamous Cell Carcinoma'],
  ['cscc_ranson_2022', 'Cutaneous Squamous Cell Carcinoma'],
  ['cscc_ucsf_2021', 'Cutaneous Squamous Cell Carcinoma'],
  ['lipo_msk_2024', 'Dedifferentiated Liposarcoma'],
  ['desm_broad_2015', 'Desmoplastic Melanoma'],
  ['dlbc_broad_2012', 'Diffuse Large B-Cell Lymphoma, NOS'],
  ['dlbcl_duke_2017', 'Diffuse Large B-Cell Lymphoma, NOS'],
  ['mbn_msk_2024', 'Diffuse Large B-Cell Lymphoma, NOS'],
  ['pcnsl_mayo_2015', 'Diffuse Large B-Cell Lymphoma, NOS'],
  ['ucec_msk_dacruzpaula_2025', 'Endometrial Carcinoma'],
  ['egc_msk_tp53_ccr_2022', 'Esophageal Adenocarcinoma'],
  ['egc_mskcc_2020', 'Esophageal Adenocarcinoma'],
  ['esca_broad', 'Esophageal Adenocarcinoma'],
  ['escc_icgc', 'Esophageal Squamous Cell Carcinoma'],
  ['escc_ucla_2014', 'Esophageal Squamous Cell Carcinoma'],
  ['egc_tmucih_2015', 'Esophagogastric Adenocarcinoma'],
  ['egc_trap_ccr_msk_2023', 'Esophagogastric Adenocarcinoma'],
  ['egc_trap_msk_2020', 'Esophagogastric Cancer (gastric/esophageal)'],
  ['es_dfarber_broad_2014', 'Ewing Sarcoma'],
  ['es_dsrct_msk_2023', 'Ewing Sarcoma'],
  ['es_iocurie_2014', 'Ewing Sarcoma'],
  ['soft_tissue_msk_2025', 'Ewing Sarcoma'],
  ['mbn_mdacc_2013', 'Follicular Lymphoma'],
  ['gbc_msk_2018', 'Gallbladder Cancer'],
  ['gbc_shanghai_2014', 'Gallbladder Cancer'],
  ['gist_msk_2022', 'Gastrointestinal Stromal Tumor'],
  ['gist_msk_2023', 'Gastrointestinal Stromal Tumor'],
  ['gist_msk_2025', 'Gastrointestinal Stromal Tumor'],
  ['sarcoma_mskcc_2022', 'Gastrointestinal Stromal Tumor'],
  ['nhl_bcgsc_2011', 'Germinal Center B-Cell Type'],
  ['nhl_bcgsc_2013', 'Germinal Center B-Cell Type'],
  ['difg_glass', 'Glioblastoma'],
  ['difg_glass_2019', 'Glioblastoma'],
  ['gbm_columbia_2019', 'Glioblastoma Multiforme'],
  ['gbm_mayo_pdx_sarkaria_2019', 'Glioblastoma Multiforme'],
  ['glioma_msk_2018', 'Glioblastoma Multiforme'],
  ['glioma_mskcc_2019', 'Glioblastoma Multiforme'],
  ['hnsc_broad', 'Head and Neck Squamous Cell Carcinoma'],
  ['hnsc_jhu', 'Head and Neck Squamous Cell Carcinoma'],
  ['hnsc_mdanderson_2013', 'Head and Neck Squamous Cell Carcinoma'],
  ['liad_inserm_fr_2014', 'Hepatocellular Adenoma'],
  ['lihc_amc_prv', 'Hepatocellular Adenoma'],
  ['hcc_clca_2024', 'Hepatocellular Carcinoma'],
  ['hcc_inserm_fr_2015', 'Hepatocellular Carcinoma'],
  ['hcc_jcopo_msk_2023', 'Hepatocellular Carcinoma'],
  ['hcc_meric_2021', 'Hepatocellular Carcinoma'],
  ['hcc_msk_venturaa_2018', 'Hepatocellular Carcinoma'],
  ['hcc_mskimpact_2018', 'Hepatocellular Carcinoma'],
  ['lihc_riken', 'Hepatocellular Carcinoma'],
  ['hccihch_pku_2019', 'Hepatocellular Carcinoma plus Intrahepatic Cholangiocarcinoma'],
  ['hgsoc_msk_2021', 'High-Grade Serous Ovarian Cancer'],
  ['histiocytosis_cobi_msk_2019', 'Histiocytic and Dendritic Cell Neoplasms'],
  ['brca_broad', 'Infiltrating Ductal Carcinoma'],
  ['biliary_tract_msk_2026', 'Intrahepatic Cholangiocarcinoma'],
  ['chol_jhu_2013', 'Intrahepatic Cholangiocarcinoma'],
  ['chol_msk_2018', 'Intrahepatic Cholangiocarcinoma'],
  ['hcc_msk_2024', 'Intrahepatic Cholangiocarcinoma'],
  ['ihch_ismms_2015', 'Intrahepatic Cholangiocarcinoma'],
  ['ihch_msk_2021', 'Intrahepatic Cholangiocarcinoma'],
  ['ihch_mskcc_2020', 'Intrahepatic Cholangiocarcinoma'],
  ['ihch_smmu_2014', 'Intrahepatic Cholangiocarcinoma'],
  ['brca_bccrc_xenograft_2014', 'Invasive Breast Cancer'],
  ['brca_bccrc', 'Invasive Breast Carcinoma'],
  ['brca_dfci_2020', 'Invasive Breast Carcinoma'],
  ['brca_iatlas_anders_2022', 'Invasive Breast Carcinoma'],
  ['brca_igr_2015', 'Invasive Breast Carcinoma'],
  ['brca_jup_msk_2020', 'Invasive Breast Carcinoma'],
  ['brca_mskcc_2019', 'Invasive Breast Carcinoma'],
  ['brca_sanger', 'Invasive Breast Carcinoma'],
  ['lgsoc_mapk_msk_2022', 'Low-Grade Serous Ovarian Cancer'],
  ['csf_msk_2024', 'Lung'],
  ['alk_msk_2026', 'Lung Adenocarcinoma'],
  ['bm_nsclc_mskcc_2023', 'Lung Adenocarcinoma'],
  ['luad_broad', 'Lung Adenocarcinoma'],
  ['luad_cas_2020', 'Lung Adenocarcinoma'],
  ['luad_msk_npjpo_2021', 'Lung Adenocarcinoma'],
  ['luad_mskcc_2015', 'Lung Adenocarcinoma'],
  ['luad_mskcc_2020', 'Lung Adenocarcinoma'],
  ['luad_mskcc_2023_met_organotropism', 'Lung Adenocarcinoma'],
  ['luad_mskimpact_2021', 'Lung Adenocarcinoma'],
  ['luad_oncosg_2020', 'Lung Adenocarcinoma'],
  ['luad_tsp', 'Lung Adenocarcinoma'],
  ['lung_msk_2017', 'Lung Adenocarcinoma'],
  ['lung_msk_mind_2020', 'Lung Adenocarcinoma'],
  ['lung_msk_pdx', 'Lung Adenocarcinoma'],
  ['lung_nci_2022', 'Lung Adenocarcinoma'],
  ['nsclc_ctdx_msk_2022', 'Lung Adenocarcinoma'],
  ['nsclc_mskcc_2015', 'Lung Adenocarcinoma'],
  ['nsclc_mskcc_2018', 'Lung Adenocarcinoma'],
  ['nsclc_pd1_msk_2018', 'Lung Adenocarcinoma'],
  ['lung_smc_2016', 'Lung Squamous Cell Carcinoma'],
  ['mpnst_mskcc', 'Malignant Peripheral Nerve Sheath Tumor'],
  ['mcl_idibips_2013', 'Mantle Cell Lymphoma'],
  ['mbl_broad_2012', 'Medulloblastoma'],
  ['mbl_dkfz_2017', 'Medulloblastoma'],
  ['mbl_icgc', 'Medulloblastoma'],
  ['mbl_pcgp', 'Medulloblastoma'],
  ['mbl_sickkids_2016', 'Medulloblastoma'],
  ['pediatric_dkfz_2017', 'Medulloblastoma'],
  ['mel_dfci_2019', 'Melanoma'],
  ['mel_iatlas_gide_2019', 'Melanoma'],
  ['mel_iatlas_hugo_ucla_2016', 'Melanoma'],
  ['mel_iatlas_liu_2019', 'Melanoma'],
  ['mel_iatlas_riaz_nivolumab_2017', 'Melanoma'],
  ['mel_ucla_2016', 'Melanoma'],
  ['skcm_broad_brafresist_2012', 'Melanoma'],
  ['skcm_broad_dfarber', 'Melanoma'],
  ['mng_utoronto_2021', 'Meningioma'],
  ['mbc_msk_2021', 'Metaplastic Breast Cancer'],
  ['appendiceal_msk_2022', 'Mucinous Adenocarcinoma of the Appendix'],
  ['mds_iwg_2022', 'Myelodysplastic Syndromes'],
  ['mds_tokyo_2011', 'Myelodysplastic Syndromes'],
  ['mnm_washu_2016', 'Myeloid Neoplasm'],
  ['mpn_cimr_2013', 'Myeloproliferative Neoplasms'],
  ['npc_nusingapore', 'Nasopharyngeal Carcinoma'],
  ['nbl_amc_2012', 'Neuroblastoma'],
  ['nbl_broad_2013', 'Neuroblastoma'],
  ['nbl_msk_2023', 'Neuroblastoma'],
  ['nbl_ucologne_2015', 'Neuroblastoma'],
  ['nfib_ctf_biobank_2025', 'Neurofibromatosis type 1 (plexiform neurofibroma)'],
  ['gct_msk_2016', 'Non-Seminomatous Germ Cell Tumor'],
  ['gct_msk_2020', 'Non-Seminomatous Germ Cell Tumor'],
  ['nsclc_tracerx_2017', 'Non-Small Cell Lung Cancer'],
  ['nsclc_unito_2016', 'Non-Small Cell Lung Cancer'],
  ['normal_skin_fibroblast_2024', 'Normal Skin (non-tumor)'],
  ['normal_skin_keratinocytes_2024', 'Normal Skin (non-tumor)'],
  ['normal_skin_melanocytes_2024', 'Normal Skin (non-tumor)'],
  ['difg_msk_2023', 'Oligodendroglioma'],
  ['sarcoma_ucla_2024', 'Osteosarcoma'],
  ['ovary_geomx_gray_foundation_2024', 'Ovarian Cancer'],
  ['mycf_msk_2026', 'Pan-cancer (MYC-family amplified)'],
  ['bowel_colitis_msk_2022', 'Pan-cancer / multiple types'],
  ['ccle_broad_2019', 'Pan-cancer / multiple types'],
  ['ccle_broad_2025', 'Pan-cancer / multiple types'],
  ['ccle_genentech_2014', 'Pan-cancer / multiple types'],
  ['cellline_ccle_broad', 'Pan-cancer / multiple types'],
  ['cellline_nci60', 'Pan-cancer / multiple types'],
  ['cfdna_msk_2019', 'Pan-cancer / multiple types'],
  ['hdcn_msk_2025', 'Pan-cancer / multiple types'],
  ['heme_msk_impact_2022', 'Pan-cancer / multiple types'],
  ['lymphoma_cellline_msk_2020', 'Pan-cancer / multiple types'],
  ['metastatic_solid_tumors_mich_2017', 'Pan-cancer / multiple types'],
  ['mixed_allen_2018', 'Pan-cancer / multiple types'],
  ['mixed_cfdna_msk_2020', 'Pan-cancer / multiple types'],
  ['mixed_impact_subset_2022', 'Pan-cancer / multiple types'],
  ['mixed_kunga_msk_2022', 'Pan-cancer / multiple types'],
  ['mixed_pipseq_2017', 'Pan-cancer / multiple types'],
  ['mixed_selpercatinib_2020', 'Pan-cancer / multiple types'],
  ['msk_access_2021', 'Pan-cancer / multiple types'],
  ['msk_ch_2020', 'Pan-cancer / multiple types'],
  ['msk_ch_2023', 'Pan-cancer / multiple types'],
  ['msk_ch_ped_2021', 'Pan-cancer / multiple types'],
  ['msk_chord_2024', 'Pan-cancer / multiple types'],
  ['msk_ctdna_vte_2024', 'Pan-cancer / multiple types'],
  ['msk_impact_2017', 'Pan-cancer / multiple types'],
  ['msk_impact_50k_2026', 'Pan-cancer / multiple types'],
  ['msk_met_2021', 'Pan-cancer / multiple types'],
  ['msk_spectrum_tme_2022', 'Pan-cancer / multiple types'],
  ['ntrk_msk_2019', 'Pan-cancer / multiple types'],
  ['pan_origimed_2020', 'Pan-cancer / multiple types'],
  ['pancan_mappyacts_2022', 'Pan-cancer / multiple types'],
  ['pancan_mimsi_msk_2024', 'Pan-cancer / multiple types'],
  ['pancan_pdmr_2025', 'Pan-cancer / multiple types'],
  ['pancan_pdx_uthsa_2023', 'Pan-cancer / multiple types'],
  ['pancan_ped_mai_msk_2025', 'Pan-cancer / multiple types'],
  ['summit_2018', 'Pan-cancer / multiple types'],
  ['tmb_mskcc_2018', 'Pan-cancer / multiple types'],
  ['paad_iatlas_prince_2022', 'Pancreatic Adenocarcinoma'],
  ['paad_icgc', 'Pancreatic Adenocarcinoma'],
  ['paad_qcmg_uq_2016', 'Pancreatic Adenocarcinoma'],
  ['paad_utsw_2015', 'Pancreatic Adenocarcinoma'],
  ['pancreas_msk_2024', 'Pancreatic Adenocarcinoma'],
  ['pdac_msk_2024', 'Pancreatic Adenocarcinoma'],
  ['paad_msk_2025', 'Pancreatic Cancer'],
  ['pancreas_ctdna_msk_2025', 'Pancreatic Cancer (ctDNA)'],
  ['pan_pdo_wcm_2026', 'Pancreatic Cancer (organoids)'],
  ['panet_arcnet_2017', 'Pancreatic Neuroendocrine Tumor'],
  ['panet_jhu_2011', 'Pancreatic Neuroendocrine Tumor'],
  ['panet_msk_2018', 'Pancreatic Neuroendocrine Tumor'],
  ['panet_msk_erc_2023', 'Pancreatic Neuroendocrine Tumor'],
  ['panet_shanghai_2013', 'Pancreatic Neuroendocrine Tumor'],
  ['hnsc_a5consortium_2025', 'Paraganglioma'],
  ['braf_msk_impact_2024', 'Pilocytic Astrocytoma'],
  ['lgg_ctf_synodos_2025', 'Pilocytic Astrocytoma'],
  ['past_dkfz_heidelberg_2013', 'Pilocytic Astrocytoma'],
  ['ptad_msk_2024', 'Pituitary Adenoma'],
  ['mm_broad', 'Plasma Cell Myeloma'],
  ['blca_plasmacytoid_mskcc_2016', 'Plasmacytoid/Signet Ring Cell Bladder Carcinoma'],
  ['plmeso_nyu_2015', 'Pleural Mesothelioma'],
  ['plmeso_msk_2024', 'Pleural Mesothelioma, Biphasic Type'],
  ['nst_nfosi_ntap', 'Plexiform Neurofibroma'],
  ['thyroid_mskcc_2016', 'Poorly Differentiated Thyroid Carcinoma'],
  ['pcnsl_msk_2024', 'Primary DLBCL of the central nervous system'],
  ['prostate_dkfz_2018', 'Prostate'],
  ['braf_msk_archer_2024', 'Prostate Adenocarcinoma'],
  ['mpcproject_broad_2021', 'Prostate Adenocarcinoma'],
  ['prad_broad', 'Prostate Adenocarcinoma'],
  ['prad_broad_2013', 'Prostate Adenocarcinoma'],
  ['prad_cdk12_mskcc_2020', 'Prostate Adenocarcinoma'],
  ['prad_cpcg_2017', 'Prostate Adenocarcinoma'],
  ['prad_eururol_2017', 'Prostate Adenocarcinoma'],
  ['prad_fhcrc', 'Prostate Adenocarcinoma'],
  ['prad_idhmut_msk_2025', 'Prostate Adenocarcinoma'],
  ['prad_mcspc_mskcc_2020', 'Prostate Adenocarcinoma'],
  ['prad_mich', 'Prostate Adenocarcinoma'],
  ['prad_msk_2019', 'Prostate Adenocarcinoma'],
  ['prad_msk_stopsack_2021', 'Prostate Adenocarcinoma'],
  ['prad_mskcc', 'Prostate Adenocarcinoma'],
  ['prad_mskcc_2014', 'Prostate Adenocarcinoma'],
  ['prad_mskcc_2017', 'Prostate Adenocarcinoma'],
  ['prad_mskcc_cheny1_organoids_2014', 'Prostate Adenocarcinoma'],
  ['prad_organoids_msk_2022', 'Prostate Adenocarcinoma'],
  ['prad_p1000', 'Prostate Adenocarcinoma'],
  ['prad_pik3r1_msk_2021', 'Prostate Adenocarcinoma'],
  ['prad_su2c_2015', 'Prostate Adenocarcinoma'],
  ['prad_su2c_2019', 'Prostate Adenocarcinoma'],
  ['prostate_msk_2024', 'Prostate Adenocarcinoma'],
  ['prad_msk_2025', 'Prostate Cancer'],
  ['prad_msk_mdanderson_2023', 'Prostate Cancer'],
  ['prostate_pcbm_swiss_2019', 'Prostate Cancer'],
  ['rectal_msk_2019', 'Rectal Adenocarcinoma'],
  ['rectal_msk_2022', 'Rectal Adenocarcinoma'],
  ['rcc_iatlas_immotion150_2018', 'Renal Cell Carcinoma'],
  ['ccrcc_dfci_2019', 'Renal Clear Cell Carcinoma'],
  ['ccrcc_iatlas_choueiri_2016', 'Renal Clear Cell Carcinoma'],
  ['ccrcc_irc_2014', 'Renal Clear Cell Carcinoma'],
  ['ccrcc_utokyo_2013', 'Renal Clear Cell Carcinoma with Sarcomatoid Features'],
  ['nccrcc_genentech_2014', 'Renal Non-Clear Cell Carcinoma'],
  ['rbl_cfdna_msk_2020', 'Retinoblastoma'],
  ['rbl_mskcc_2020', 'Retinoblastoma'],
  ['mrt_bcgsc_2016', 'Rhabdoid Cancer'],
  ['rms_nih_2014', 'Rhabdomyosarcoma'],
  ['lms_msk_2026', 'Sarcoma, NOS'],
  ['sarc_mskcc', 'Sarcoma, NOS'],
  ['sarcoma_msk_2022', 'Sarcoma, NOS'],
  ['schw_ctf_synodos_2025', 'Schwannoma'],
  ['pact_jhu_2011', 'Serous Cystadenoma of the Pancreas'],
  ['ovarian_msk_2025', 'Serous Ovarian Cancer'],
  ['ctcl_columbia_2015', 'Sezary Syndrome'],
  ['bcc_unige_2016', 'Skin Cancer, Non-Melanoma'],
  ['scco_mskcc', 'Small Cell Carcinoma of the Ovary'],
  ['lung_pdx_msk_2021', 'Small Cell Lung Cancer'],
  ['sclc_cancercell_gardner_2017', 'Small Cell Lung Cancer'],
  ['sclc_clcgp', 'Small Cell Lung Cancer'],
  ['sclc_jhu', 'Small Cell Lung Cancer'],
  ['sclc_ucologne_2015', 'Small Cell Lung Cancer'],
  ['stmyec_wcm_2022', 'Soft Tissue Sarcoma'],
  ['sft_sysucc_2023', 'Solitary Fibrous Tumor/Hemangiopericytoma'],
  ['soft_tissue_myod1_msk_2025', 'Spindle Cell Rhabdomyosarcoma'],
  ['vsc_cuk_2018', 'Squamous Cell Carcinoma of the Vulva/Vagina'],
  ['egc_msk_2017', 'Stomach Adenocarcinoma'],
  ['egc_msk_2023', 'Stomach Adenocarcinoma'],
  ['stad_oncosg_2018', 'Stomach Adenocarcinoma'],
  ['stad_pfizer_uhongkong', 'Stomach Adenocarcinoma'],
  ['stad_uhongkong', 'Stomach Adenocarcinoma'],
  ['stad_utokyo', 'Stomach Adenocarcinoma'],
  ['tet_nci_2014', 'Thymic Epithelial Tumor'],
  ['urcc_mskcc_2016', 'Unclassified Renal Cell Carcinoma'],
  ['bladder_msk_2024', 'Upper Tract Urothelial Carcinoma'],
  ['utuc_cornell_baylor_mdacc_2019', 'Upper Tract Urothelial Carcinoma'],
  ['utuc_igbmc_2021', 'Upper Tract Urothelial Carcinoma'],
  ['utuc_msk_2019', 'Upper Tract Urothelial Carcinoma'],
  ['utuc_mskcc_2015', 'Upper Tract Urothelial Carcinoma'],
  ['utuc_pdx_msk_2019', 'Upper Tract Urothelial Carcinoma'],
  ['ucs_jhu_2014', 'Uterine Carcinosarcoma/Uterine Malignant Mixed Mullerian Tumor'],
  ['uccc_nih_2017', 'Uterine Clear Cell Carcinoma'],
  ['ucec_ccr_cfdna_msk_2022', 'Uterine Corpus Endometrial Carcinoma'],
  ['ucec_ccr_msk_2022', 'Uterine Corpus Endometrial Carcinoma'],
  ['ucec_ancestry_cds_msk_2023', 'Uterine Endometrioid Carcinoma'],
  ['ucec_msk_2018', 'Uterine Endometrioid Carcinoma'],
  ['ucec_msk_2024', 'Uterine Endometrioid Carcinoma'],
  ['ucs_msk_2024', 'Uterine Endometrioid Carcinoma'],
  ['uec_msk_2024', 'Uterine Endometrioid Carcinoma'],
  ['lms_msk_2024', 'Uterine Leiomyosarcoma'],
  ['usarc_msk_2020', 'Uterine Leiomyosarcoma'],
];

/** Scrollable table with sticky header — used for dataset catalogs. */
const CatalogTable: React.FC<{
  columns: string[];
  rows: React.ReactNode[][];
  maxHeight?: number;
  noWrapCols?: number[];
}> = ({ columns, rows, maxHeight = 420, noWrapCols = [] }) => (
  <div style={{ maxHeight, overflow: 'auto', border: '1px solid #e2e6ed', borderRadius: 8, marginBottom: 12 }}>
    <table style={{ width: '100%', fontSize: 12.5, borderCollapse: 'collapse' }}>
      <thead>
        <tr>
          {columns.map((c, i) => (
            <th key={i} style={{ position: 'sticky', top: 0, background: '#fafafa', padding: '6px 10px', textAlign: 'left', borderBottom: '2px solid #e2e6ed', zIndex: 1, whiteSpace: 'nowrap' }}>{c}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} style={{ borderBottom: '1px solid #f0f2f5' }}>
            {r.map((cell, j) => (
              <td key={j} style={{ padding: '4px 10px', verticalAlign: 'top', whiteSpace: noWrapCols.includes(j) ? 'nowrap' : undefined }}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

  const [openGroups, setOpenGroups] = useState<string[]>([]);
  expandGroupRef = (key: string) =>
    setOpenGroups((prev) => (prev.includes(key) ? prev : [...prev, key]));
  isGroupOpenRef = (key: string) => openGroups.includes(key);
  const toggleGroup = (key: string, keys: string | string[]) => {
    const open = Array.isArray(keys) ? keys.includes(key) : keys === key;
    setOpenGroups((prev) =>
      open ? (prev.includes(key) ? prev : [...prev, key]) : prev.filter((k) => k !== key),
    );
  };
  /** Collapsible group header: title + "click to expand/collapse" affordance. */
  const groupLabel = (key: string, title: string) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
      <Title level={5} style={{ margin: 0 }}>{title}</Title>
      <Text type="secondary" style={{ fontSize: 12, fontStyle: 'italic' }}>
        {openGroups.includes(key) ? '· click to collapse' : '· click to expand'}
      </Text>
    </span>
  );
  return (
  <DocLayout
    sectionId="analysis"
    title="3 Clinical Omics Association Analysis"
    subtitle="Omics × clinical enrichment analysis: the data, the statistics, and how to read each result tab."
  >
    <PdfButton />

    {/* ── Overview & data sources ── */}
    <div id="an-overview" style={{ scrollMarginTop: 80 }}>
      <Title level={4}>Overview &amp; Data Sources</Title>
      <Paragraph>
        The <Tag color="orange">Analysis</Tag> page (<Text code>/clinomicscope/analysis</Text>) runs the <Text strong>clinical–omics association analysis</Text> engine: pick one of <Text strong>640 curated datasets</Text>, choose the
        omics layer and genes, then test how they associate with clinical or metadata variables — including
        <Text strong> signature scores</Text> and <Text strong>MSigDB pathway activity</Text> — with proper statistical
        tests and FDR control. The same standardized schema powers both recommendation and analysis.
      </Paragraph>
      <Paragraph>
        The 640 datasets come from <Text strong>five hubs</Text>, each dataset stored as its own SQLite database:
      </Paragraph>
      <Card size="small" style={{ marginBottom: 12, background: '#fafafa' }}>
        <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #e2e6ed' }}>
              <th style={{ padding: 6, textAlign: 'left' }}>Hub</th>
              <th style={{ padding: 6, textAlign: 'left' }}>Datasets</th>
              <th style={{ padding: 6, textAlign: 'left' }}>Omics layers</th>
              <th style={{ padding: 6, textAlign: 'left' }}>Notes</th>
            </tr>
          </thead>
          <tbody>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><Text strong>GDC / TCGA</Text></td>
              <td style={{ padding: 6 }}>68 datasets (TCGA, TARGET, CPTAC, APOLLO and other GDC projects)</td>
              <td style={{ padding: 6 }}>Expression · Methylation · CNA · Mutation · <Text strong>signature scores · MSigDB pathways</Text></td>
              <td style={{ padding: 6 }}>The only hub with sigscore / msigdb tables; patient-level clinical data</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><Text strong>cBioPortal</Text></td>
              <td style={{ padding: 6 }}>cancer studies (e.g. brca_metabric)</td>
              <td style={{ padding: 6 }}>Expression · CNA · Mutation</td>
              <td style={{ padding: 6 }}>Sample = patient</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><Text strong>GEO &amp; ICI</Text></td>
              <td style={{ padding: 6 }}>GEO survival cohorts · TIDE · iAtlas ICI</td>
              <td style={{ padding: 6 }}>Expression (+ clinical)</td>
              <td style={{ padding: 6 }}>Immunotherapy cohorts; sample = patient; no mutation/CNA/msigdb</td>
            </tr>
            <tr>
              <td style={{ padding: 6 }}><Text strong>PDC</Text></td>
              <td style={{ padding: 6 }}>CPTAC pan-cancer proteomics</td>
              <td style={{ padding: 6 }}>Protein · Phospho · Acetyl · Glyco · Ubi · CNA</td>
              <td style={{ padding: 6 }}>Sample = patient</td>
            </tr>
            <tr>
              <td style={{ padding: 6 }}><Text strong>Integrative Hub</Text></td>
              <td style={{ padding: 6 }}>in-house ccRCC single-cell &amp; spatial cohorts</td>
              <td style={{ padding: 6 }}>— (expression served by the cell-browser platform)</td>
              <td style={{ padding: 6 }}>Sample-level clinical metadata; no analyzable omics layer</td>
            </tr>
          </tbody>
        </table>
      </Card>
      <Paragraph style={{ fontSize: 13 }}>
        Omics values are pre-processed per layer: expression as <Text code>log2(TPM+1)</Text> (hubs mix RNA-seq
        TPM/RSEM/counts, Affymetrix and Nanostring — the per-dataset axis label shown in the results is authoritative),
        methylation as 450K <Text strong>beta values</Text> (×1000, keyed by <Text code>cg…</Text> probes with mapped
        genes), CNA as per-dataset copy-number calls (e.g. GISTIC 2.0 or ASCAT, −2…2 scale), and PDC proteomics as log2
        ratios keyed by RefSeq protein identifiers. All layers share a unified missing-value sentinel and are aligned
        sample-by-sample.
      </Paragraph>
      <Paragraph>
        <Button
          type="primary" size="small"
          style={{ borderRadius: 6, maxWidth: '100%', whiteSpace: 'normal', height: 'auto',
                   lineHeight: 1.45, textAlign: 'left', padding: '5px 10px' }}
          onClick={() => window.open('/clinomicscope/analysis', '_blank', 'noopener,noreferrer')}
        >
          Try it now — open the Analysis page with the full 15-module suite ›
        </Button>
      </Paragraph>
    </div>

    <Divider />

    {/* ── Datasets & data processing ── */}
    <div id="an-datasets" style={{ scrollMarginTop: 80 }}>
      <Title level={4}>Datasets &amp; Data Processing</Title>
      <Paragraph>
        Each of the <Text strong>640 datasets</Text> is stored as its own SQLite database and was built by a
        standardized bioinformatics pipeline. The sections below describe, per hub, the <Text strong>data sources</Text>
        (public-repository accession; literature + PMID added only for datasets that are <Text strong>not</Text> stored
        in a known public repository) and the <Text strong>omics data processing</Text> that turns raw public data into
        the queryable format. Expand each hub for the details.
      </Paragraph>

      {/* Hub 1 — GDC / TCGA */}
      <div id="an-ds-gdc" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-ds-gdc') ? ['an-ds-gdc'] : []}
          onChange={(keys) => toggleGroup('an-ds-gdc', keys)}
          items={[
            {
              key: 'an-ds-gdc',
              label: groupLabel('an-ds-gdc', 'GDC / TCGA — Pan-Cancer Atlas & GDC projects'),
              children: (
                <>
                  <Title level={5}>Data sources</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>TCGA Pan-Cancer Atlas</Text> — 33 cancer types, obtained from the GDC (Genomic Data
                    Commons) via the UCSC Xena GDC Hub. Public repository data (repository + accession only):
                    mRNA expression (RNA-seq, RSEM; ~11,000 tumor samples), microRNA expression, DNA methylation
                    (Illumina 450K, beta values; ~9,700 samples), protein expression (RPPA; ~200 proteins /
                    phospho-sites), somatic mutations (MC3 unified MAF calls), copy number (GISTIC2 gene-level calls),
                    PARADIGM pathway activity, clinical outcomes (TCGA-CDR: OS / DSS / DFI / PFI + staging), and
                    tumor-phenotype scores (stemness, HRD, purity/ploidy, immune infiltration, pathway activities).
                  </Paragraph>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Immune-landscape companion data</Text> (with the original publication) — immune
                    subtypes C1–C6, 160 immune signatures, leukocyte estimates, neoantigen load, mutation load and
                    ABSOLUTE / segment-based CNV features. <Text italic>Thorsson V, et al. Immunity 2018;48(4):812–830 —
                    PMID 29628290.</Text>
                  </Paragraph>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>GDC non-TCGA projects</Text> — 35 projects from the GDC Data Portal (and the UCSC Xena
                    GDC Hub where ready matrices exist): TARGET pediatric projects (ALL, AML, CCSK, NBL, OS, RT, WT),
                    CPTAC-2/3 (proteogenomics), ALCHEMIST-ALCH, APOLLO-LUAD, BEATAML1.0, CGCI (Burkitt lymphoma /
                    pediatric), CMI / MMRF-COMMPASS (multiple myeloma), CTSP-DLBCL1, EXCEPTIONAL_RESPONDERS, HCMI-CMDC,
                    MP2PRT (pediatric ALL / Wilms), NCICCR-DLBCL, OHSU-CNL, ORGANOID-PANCREATIC, RC-PTCL, REBC-THYR and
                    WCDT-MCRPC — contributing expression (RNA-seq), DNA methylation, gene-level copy number and somatic
                    mutations.
                  </Paragraph>
                  <Title level={5}>Data layers & project catalog</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Data layers</Text> (TCGA Pan-Cancer Atlas, GDC / UCSC Xena GDC Hub):
                  </Paragraph>
                  <CatalogTable maxHeight={260}
                    columns={['Data layer', 'Source repository', 'Content']}
                    rows={[
                      ['mRNA expression (RNA-seq, RSEM)', 'GDC / UCSC Xena GDC Hub', '~11,000 tumor samples, gene-level expression'],
                      ['microRNA expression', 'GDC / UCSC Xena GDC Hub', 'pan-cancer miRNA expression'],
                      ['DNA methylation (Illumina 450K array)', 'GDC / UCSC Xena GDC Hub', '~9,700 samples, beta values'],
                      ['Protein expression (RPPA)', 'GDC / UCSC Xena GDC Hub', '~200 proteins / phospho-sites'],
                      ['Somatic mutations (MC3)', 'GDC / UCSC Xena GDC Hub', 'unified mutation calls (MAF)'],
                      ['Copy number (GISTIC2)', 'GDC / UCSC Xena GDC Hub', 'gene-level thresholded calls'],
                      ['PARADIGM pathway activity', 'GDC / UCSC Xena GDC Hub', 'inferred pathway activity'],
                      ['Clinical outcomes (TCGA-CDR)', 'GDC / UCSC Xena GDC Hub', 'OS / DSS / DFI / PFI + staging'],
                      ['Tumor-phenotype scores', 'GDC / UCSC Xena GDC Hub', 'stemness, HRD, purity/ploidy, immune infiltration, pathway activities'],
                    ]}
                  />
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>GDC non-TCGA projects</Text> — the 35 projects (some grouped per consortium) and their
                    disease context:
                  </Paragraph>
                  <CatalogTable maxHeight={260}
                    columns={['Project', 'Disease context']}
                    rows={[
                      ['ALCHEMIST-ALCH', 'Adjuvant lung cancer (adenocarcinoma + squamous)'],
                      ['APOLLO-LUAD', 'Lung adenocarcinoma'],
                      ['BEATAML1.0-COHORT', 'Acute myeloid leukemia'],
                      ['CCG-CUPP', 'Pediatric / young-adult cancer'],
                      ['CDDP_EAGLE-1', 'Pancreatic / other solid tumors'],
                      ['CGCI-BLGSP, CGCI-HTMCP-CC / -DLBCL / -LC', 'Burkitt lymphoma / pediatric cancers'],
                      ['CMI-ASC, CMI-MBC, CMI-MPC', 'Multiple myeloma and precursor states'],
                      ['CPTAC-2, CPTAC-3', 'Proteogenomics (breast, colorectal, ovarian, lung, etc.)'],
                      ['CTSP-DLBCL1', 'Diffuse large B-cell lymphoma'],
                      ['EXCEPTIONAL_RESPONDERS-ER', 'Exceptional responders'],
                      ['HCMI-CMDC', 'Human Cancer Models Initiative'],
                      ['MMRF-COMMPASS', 'Multiple myeloma'],
                      ['MP2PRT-ALL, MP2PRT-WT', 'Pediatric ALL / Wilms tumor'],
                      ['NCICCR-DLBCL', 'Diffuse large B-cell lymphoma'],
                      ['OHSU-CNL', 'Chronic lymphocytic leukemia'],
                      ['ORGANOID-PANCREATIC', 'Pancreatic cancer organoids'],
                      ['RC-PTCL', 'Peripheral T-cell lymphoma'],
                      ['REBC-THYR', 'Thyroid cancer'],
                      ['TARGET-ALL-P1/P2/P3, TARGET-AML, TARGET-CCSK, TARGET-NBL, TARGET-OS, TARGET-RT, TARGET-WT', 'Pediatric cancer (ALL, AML, CCSK, NBL, OS, rhabdoid, WT)'],
                      ['WCDT-MCRPC', 'Metastatic castration-resistant prostate cancer'],
                    ]}
                  />
                  <Title level={5}>Data processing</Title>
                  <ul style={{ fontSize: 13, lineHeight: 2 }}>
                    <li><Text strong>Expression.</Text> Transcript-based gene identifiers are converted to standard gene
                      symbols; RNA-seq read counts are normalized by gene length and sequencing depth to TPM and
                      log2-transformed (<Text code>log2(TPM+1)</Text>), so expression levels are comparable across genes
                      and across samples; TCGA aliquot barcodes are mapped back to patients and non-tumor (normal)
                      samples are excluded, so each record corresponds to a tumor sample of a patient.</li>
                    <li><Text strong>Methylation.</Text> Illumina 450K / EPIC / 27K beta values (0–1) where available;
                      probes are mapped to genes with standard platform annotations, queryable at both probe and gene
                      level.</li>
                    <li><Text strong>Copy number.</Text> TCGA uses GISTIC2 thresholded calls (−2 … +2); GDC projects
                      convert ASCAT gene-level copy number to a uniform three-state view — loss (−1), neutral (0),
                      gain (+1) — using consistent thresholds; both representations therefore give a uniform
                      "loss / neutral / gain" queryable view.</li>
                    <li><Text strong>Mutations.</Text> Mutation calls from standard MAF files (MC3 for TCGA) are reduced
                      to a compact patient × gene mutation table retaining the gene and variant class, so per-gene
                      mutation status can be queried across patients.</li>
                    <li><Text strong>Clinical.</Text> GDC patient/sample/case annotations and the TCGA-CDR
                      survival-outcome resource are cleaned and harmonized: common "unknown / not reported" notations
                      removed, binary values and sex normalized, OS / DSS / DFI / PFI represented as standardized
                      status + time fields, and cancer type and clinical stage unified into queryable fields.</li>
                    <li><Text strong>Pathway, immune & phenotype scores.</Text> Immune subtypes (C1–C6), immune
                      signatures (68 and 160 gene sets) and cell-type infiltration estimates (TIMER, CIBERSORT, EPIC,
                      QUANTISEQ, MCP-counter); tumor biology — stemness (expression- and methylation-derived), HRD,
                      tumor purity / ploidy, aneuploidy and segment-based CNV features, neoantigen / mutation load;
                      pathway activity — ssGSEA scores for 1,387 curated MSigDB gene sets and 12 drug-target gene
                      programs. All scores are sample-level, aligned to the same patient/sample identifiers as the
                      molecular layers, so they can be directly correlated with expression, methylation, copy number,
                      mutation and clinical outcome.</li>
                  </ul>
                </>
              ),
            },
          ]}
        />
      </div>

      {/* Hub 2 — cBioPortal */}
      <div id="an-ds-cbio" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-ds-cbio') ? ['an-ds-cbio'] : []}
          onChange={(keys) => toggleGroup('an-ds-cbio', keys)}
          items={[
            {
              key: 'an-ds-cbio',
              label: groupLabel('an-ds-cbio', 'cBioPortal — 383 curated studies'),
              children: (
                <>
                  <Title level={5}>Data sources</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    All <Text strong>383 studies</Text> were obtained from the cBioPortal public repository
                    (cbioportal.org / cBioPortal Data Hub), which serves harmonized, per-study multi-omics files with
                    stable study identifiers and original citations in the portal metadata — no additional literature /
                    PMID entries are required. The collection spans MSK (MSK-IMPACT series, pediatric / heme / solid
                    tumors), iAtlas immune-checkpoint cohorts (IMvigor210, Choueiri 2016, IMmotion150, Prins 2019,
                    PRINCE, Gide / Hugo / Liu / Riaz, Anders 2022), Broad / DFCI / other academic centers (TCGA legacy,
                    JHU, MD Anderson, UTSW, Vanderbilt), ICGC projects, cell lines & pre-clinical models (CCLE, NCI-60,
                    PDX, organoids), pediatric cancer (St. Jude, DKFZ, BCGSC/POG, PPTC, NCI, TARGET), and pan-cancer /
                    consortia studies (Angiosarcoma Project, HCMI, CTF Synodos, GLASS, TRACERx, ctDNA /
                    treatment-response cohorts).
                  </Paragraph>
                  <Title level={5}>Study catalog (383 studies)</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    Each study with its disease type as annotated by the portal's clinical metadata (pan-cancer / mixed
                    cohorts are marked accordingly). Scroll within the table to browse all entries.
                  </Paragraph>
                  <CatalogTable columns={['Study accession', 'Disease type']} rows={CBIO_STUDIES.map(([acc, dis]) => [acc, dis])} noWrapCols={[0]} />
                  <Title level={5}>Data layers</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    Each study carries its own combination of the following omics layers (all stored in the same
                    per-study schema):
                  </Paragraph>
                  <CatalogTable maxHeight={260}
                    columns={['Data layer', 'Content']}
                    rows={[
                      ['Expression', 'Gene × sample matrices (microarray, RNA-seq, or z-score relative to diploid reference samples)'],
                      ['Methylation', 'Probe-level beta values (0–1) mapped to genes with standard platform annotations'],
                      ['Copy number', 'GISTIC-style discrete calls: deep deletion (−2), deletion (−1), diploid (0), gain (+1), amplification (+2)'],
                      ['Mutations', 'Patient × gene mutation table (from MAF-like files), interpreted with respect to the study\'s sequencing panel'],
                      ['Clinical data', 'Patient-level and sample-level attributes: age, gender, race, ethnicity, stage, grade, pT/pN/pM, TMB, cancer type, sample type, tissue site, OS'],
                    ]}
                  />
                  <Title level={5}>Data processing</Title>
                  <ul style={{ fontSize: 13, lineHeight: 2 }}>
                    <li><Text strong>Expression.</Text> Gene × sample matrices (microarray, RNA-seq, or z-score relative
                      to diploid reference samples, depending on the study); gene identifiers converted to standard gene
                      symbols so genes can be queried consistently across studies; sample = patient.</li>
                    <li><Text strong>Methylation.</Text> Probe-level beta values (0–1) mapped to genes with standard
                      platform annotations, queryable at probe and gene level.</li>
                    <li><Text strong>Copy number.</Text> GISTIC-style discrete scale: deep deletion (−2), deletion (−1),
                      diploid (0), gain (+1), amplification (+2), as gene × sample matrices — a uniform, queryable view
                      of per-gene copy-number status across all studies.</li>
                    <li><Text strong>Mutations.</Text> MAF-like files reduced to a compact patient × gene mutation table
                      retaining the gene and variant class; only samples covered by the study's sequencing gene panel
                      are included, so mutation status is interpreted with respect to the panel used.</li>
                    <li><Text strong>Clinical.</Text> Patient-level and sample-level attributes merged and harmonized:
                      age, gender, race, ethnicity, stage, grade, pT/pN/pM, TMB, cancer type, sample type, tissue site
                      and OS (status + months); binary values and sex/race-ethnicity normalized; all study-specific
                      attributes additionally retained verbatim so no information is lost.</li>
                    <li><Text strong>Unified representation.</Text> All omics layers are stored in the same per-study
                      schema (expression, methylation, copy number, mutation and clinical data), so the same queries and
                      analyses can be applied to any of the 383 studies.</li>
                  </ul>
                </>
              ),
            },
          ]}
        />
      </div>

      {/* Hub 3 — GEO & ICI */}
      <div id="an-ds-geo" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-ds-geo') ? ['an-ds-geo'] : []}
          onChange={(keys) => toggleGroup('an-ds-geo', keys)}
          items={[
            {
              key: 'an-ds-geo',
              label: groupLabel('an-ds-geo', 'GEO & ICI — survival & immune-checkpoint cohorts'),
              children: (
                <>
                  <Title level={5}>Data sources</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Survival cohorts (microarray)</Text> organized into 14 cancer groups (AML/ALL, bladder,
                    breast, colorectal, glioblastoma, head & neck, kidney, liver, lung, ovarian, pancreatic, prostate,
                    melanoma, gastric) from public repositories: NCBI GEO (~120 <Text code>GSE*</Text> cohorts),
                    ArrayExpress / BioStudies (<Text code>E-MTAB-4321</Text>, <Text code>E-MTAB-863</Text>,
                    <Text code>E-MTAB-864</Text>, <Text code>E-TABM-898</Text>), CGGA
                    (<Text code>CGGA-mRNAseq325</Text>, <Text code>CGGA-mRNAseq693</Text>,
                    <Text code>CGGA-mRNAarray301</Text>, <Text code>CGGA-miRNAarray198</Text>), NCI TARGET
                    (<Text code>TARGET-ALLp2</Text>, <Text code>TARGET-ALLp3</Text>, <Text code>TARGET-AML</Text>),
                    NCI caArray (<Text code>caArray_willm-00119</Text>) and REMBRANDT. Three paper-only cohorts come
                    with literature: Bhattacharjee (Lung, PMID 11707567), Beer (Lung, PMID 12118244), Hess / MDA133
                    (Breast, PMID 16896004).
                  </Paragraph>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Immune-checkpoint blockade (ICB) cohorts</Text> — RNA-seq / NanoString expression +
                    clinical data for anti-PD-1 / anti-CTLA-4 / adoptive-cell-therapy treated cohorts: Hugo 2016
                    (<Text code>GSE78220</Text>), Riaz 2017 (<Text code>GSE91096</Text>), Prat 2017
                    (<Text code>GSE93157</Text>), Lauss 2017 (<Text code>GSE100797</Text>), Kim 2018
                    (<Text code>PRJEB25780</Text>, ENA), plus paper-only Gide 2019 (PMID 30753825), Chen 2016
                    (PMID 27301722) and Nathanson 2017 (PMID 27956380).
                  </Paragraph>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Pan-ICI cohort (iAtlas)</Text> — the iAtlas ICI resource (ISB-CGC / CRI iAtlas)
                    aggregates <Text strong>23 ICI cohorts</Text> into one pan-cohort (Choueiri 2016, Gide 2019,
                    Hugo/Lo 2016, IMmotion150, IMvigor210, Kim 2018, Liu 2019, Miao 2018, Prins 2019, Riaz 2017,
                    Van Allen 2015, Zhao 2019, Prat 2017, Chen 2016, Zappasodi 2021, Anders 2022, Rose 2021,
                    Damrauer 2022, AMADEUS, PORTER, PRINCE, Melero 2019, HTAN OHSU) — Thorsson et al.,
                    <Text italic> Immunity</Text> 2018 (PMID 29628290) and Eddy et al., <Text italic>F1000Res</Text>
                    2020 (PMID 33214875).
                  </Paragraph>
                  <Title level={5}>Cohort catalog</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Survival cohorts — public repositories</Text> (repository + accession only):
                  </Paragraph>
                  <CatalogTable maxHeight={220}
                    columns={['Source repository', 'Accession(s)']}
                    rows={[
                      ['NCBI GEO', '~120 GSE* cohorts (e.g. GSE3494, GSE2034, GSE1456, GSE6532, GSE10886, GSE11121, …)'],
                      ['ArrayExpress / BioStudies (EBI)', 'E-MTAB-4321, E-MTAB-863, E-MTAB-864, E-TABM-898'],
                      ['CGGA (Chinese Glioma Genome Atlas)', 'CGGA-mRNAseq325, CGGA-mRNAseq693, CGGA-mRNAarray301, CGGA-miRNAarray198'],
                      ['NCI TARGET (GDC)', 'TARGET-ALLp2, TARGET-ALLp3, TARGET-AML'],
                      ['NCI caArray', 'caArray_willm-00119 (platform GPL8300)'],
                      ['REMBRANDT (NCI repository)', 'REMBRANDT'],
                    ]}
                  />
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Survival cohorts — paper only</Text> (not in a public repository, with literature):
                  </Paragraph>
                  <CatalogTable maxHeight={160}
                    columns={['Cohort', 'Cancer', 'PMID', 'Reference']}
                    rows={[
                      ['Bhattacharjee', 'Lung', '11707567', 'Bhattacharjee A, et al. Proc Natl Acad Sci USA 2001'],
                      ['Beer', 'Lung', '12118244', 'Beer DG, et al. Nat Med 2002'],
                      ['Hess (MDA133)', 'Breast', '16896004', 'Hess KR, et al. J Clin Oncol 2006'],
                    ]}
                  />
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Immune-checkpoint blockade (ICB) cohorts</Text> — repository accessions for the public
                    ones; PMID for the paper-only ones:
                  </Paragraph>
                  <CatalogTable maxHeight={300}
                    columns={['Cohort', 'Source', 'Accession / PMID']}
                    rows={[
                      ['Hugo 2016 (anti-PD-1 melanoma)', 'NCBI GEO', 'GSE78220'],
                      ['Riaz 2017 (nivolumab melanoma, Ipi-naive / Ipi-progressed)', 'NCBI GEO', 'GSE91096'],
                      ['Prat 2017 (anti-PD-1 NSCLC, head & neck, melanoma)', 'NCBI GEO', 'GSE93157'],
                      ['Lauss 2017 (adoptive cell therapy melanoma)', 'NCBI GEO', 'GSE100797'],
                      ['Kim 2018 (anti-PD-1 gastric cancer)', 'ENA (EBI)', 'PRJEB25780'],
                      ['Gide 2019 (anti-PD-1 / anti-PD-1+CTLA-4 melanoma)', 'Publication', 'PMID 30753825'],
                      ['Chen 2016 (anti-CTLA-4 / anti-PD-1 melanoma, NanoString)', 'Publication', 'PMID 27301722'],
                      ['Nathanson 2017 (anti-CTLA-4 melanoma, pre/post treatment)', 'Publication', 'PMID 27956380'],
                    ]}
                  />
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Pan-ICI cohort (iAtlas)</Text> — the iAtlas ICI resource (ISB-CGC / CRI iAtlas)
                    aggregates <Text strong>23 ICI cohorts</Text> into one pan-cohort: Choueiri 2016, Gide 2019,
                    Hugo/Lo 2016, IMmotion150, IMvigor210, Kim 2018, Liu 2019, Miao 2018, Prins 2019, Riaz 2017,
                    Van Allen 2015, Zhao 2019, Prat 2017, Chen 2016, Zappasodi 2021, Anders 2022, Rose 2021,
                    Damrauer 2022, AMADEUS, PORTER, PRINCE, Melero 2019, HTAN OHSU (Thorsson et al.,
                    <Text italic> Immunity</Text> 2018, PMID 29628290; Eddy et al., <Text italic>F1000Res</Text> 2020,
                    PMID 33214875).
                  </Paragraph>
                  <Title level={5}>Data processing</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Expression — microarray.</Text> The majority of the survival cohorts are Affymetrix
                    gene-expression arrays, whose raw output is at the level of <Text strong>probes</Text> rather than
                    genes. These were processed as follows:
                  </Paragraph>
                  <ul style={{ fontSize: 13, lineHeight: 2 }}>
                    <li><Text strong>Probe-to-gene mapping.</Text> Probes are annotated to official gene symbols; when
                      multiple probes measure the same gene their values are averaged into one gene-level value, giving
                      a gene × sample matrix.</li>
                    <li><Text strong>Cleaning.</Text> Missing or invalid entries (e.g. "NA", empty cells, or malformed
                      numbers) are detected and either fixed or marked as missing.</li>
                    <li><Text strong>Normalization.</Text> Values are log2-transformed and then quantile-normalized
                      within each cohort, so the expression distribution is comparable from one sample to the next;
                      genes missing in a large fraction of samples are removed.</li>
                    <li><Text strong>Batch correction.</Text> For cohorts profiled on more than one array platform,
                      ComBat removes platform-related technical differences, so samples from different platforms can be
                      analyzed together.</li>
                  </ul>
                  <ul style={{ fontSize: 13, lineHeight: 2 }}>
                    <li><Text strong>Expression — RNA-seq.</Text> Sequencing-derived gene identifiers are converted to
                      standard gene symbols; read counts are normalized by gene length and sequencing depth to TPM,
                      then log2-transformed (<Text code>log2(TPM+1)</Text>), so expression levels are comparable across
                      genes (correcting for gene length) and across samples (correcting for sequencing depth).</li>
                    <li><Text strong>Methylation.</Text> Where available, kept at the probe level (Illumina cg-probes)
                      and mapped to genes using standard Illumina platform annotations.</li>
                    <li><Text strong>Clinical.</Text> Clinical metadata arrive in many formats and terminologies and are
                      cleaned and harmonized so they can be queried across cohorts: common "unknown / not reported"
                      notations are recognized and removed; binary values (e.g. yes/no) and sex are normalized to a
                      single convention; OS and PFS are mapped to standardized status + time-in-months fields; cancer
                      types are unified; for immunotherapy cohorts, treatment response and therapy details are provided
                      as dedicated queryable fields; every original clinical column is preserved verbatim, so no
                      information is lost.</li>
                  </ul>
                </>
              ),
            },
          ]}
        />
      </div>

      {/* Hub 4 — PDC */}
      <div id="an-ds-pdc" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-ds-pdc') ? ['an-ds-pdc'] : []}
          onChange={(keys) => toggleGroup('an-ds-pdc', keys)}
          items={[
            {
              key: 'an-ds-pdc',
              label: groupLabel('an-ds-pdc', 'PDC — CPTAC pan-cancer proteogenomics'),
              children: (
                <>
                  <Title level={5}>Data sources</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    All proteogenomic data were obtained from the <Text strong>PDC (Proteomic Data Commons)</Text>, the
                    NCI repository hosting the harmonized mass-spectrometry data of the <Text strong>CPTAC</Text>
                    (Clinical Proteomic Tumor Analysis Consortium) — a public repository, so all datasets are identified
                    by repository + data layer only. The collection covers <Text strong>11 cancer types</Text>
                    (<Text code>PDC_BRCA</Text>, <Text code>PDC_ccRCC</Text>, <Text code>PDC_COAD</Text>,
                    <Text code>PDC_GBM</Text>, <Text code>PDC_HGSC</Text>, <Text code>PDC_HNSCC</Text>,
                    <Text code>PDC_LSCC</Text>, <Text code>PDC_LUAD</Text>, <Text code>PDC_MB</Text>,
                    <Text code>PDC_PDAC</Text>, <Text code>PDC_UCEC</Text>), each with multiple post-translational
                    modification layers: <Text strong>proteome</Text> (global protein abundance), <Text strong>phospho-</Text>,
                    <Text strong>acetyl-</Text>, <Text strong>N-glyco-</Text> and <Text strong>ubiquitylome</Text> (the
                    phosphoproteome is the largest, ~100k sites), plus gene-level <Text strong>copy number</Text> from
                    Broad Institute and WGS calls.
                  </Paragraph>
                  <Title level={5}>Data layers & dataset catalog</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Data layers</Text> — each cancer type is provided with the following omics layers:
                  </Paragraph>
                  <CatalogTable maxHeight={240}
                    columns={['Data layer', 'Description']}
                    rows={[
                      ['Proteome', 'Global protein abundance (tens of thousands of proteins)'],
                      ['Phosphoproteome', 'Phosphorylation sites (largest layer, ~100k sites)'],
                      ['Acetylome', 'Lysine acetylation sites'],
                      ['N-glycoproteome', 'N-linked glycosylation sites'],
                      ['Ubiquitylome', 'Ubiquitination sites'],
                      ['Copy number (CNV)', 'Gene-level copy-number alterations (Broad Institute and WGS calls)'],
                    ]}
                  />
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Dataset catalog</Text> — accession → disease type for all 11 cancer types:
                  </Paragraph>
                  <CatalogTable maxHeight={300}
                    columns={['Dataset accession', 'Disease type']}
                    rows={[
                      ['PDC_BRCA', 'Breast cancer (invasive breast carcinoma)'],
                      ['PDC_ccRCC', 'Clear cell renal cell carcinoma'],
                      ['PDC_COAD', 'Colon adenocarcinoma (colorectal)'],
                      ['PDC_GBM', 'Glioblastoma multiforme'],
                      ['PDC_HGSC', 'High-grade serous ovarian cancer'],
                      ['PDC_HNSCC', 'Head and neck squamous cell carcinoma'],
                      ['PDC_LSCC', 'Lung squamous cell carcinoma'],
                      ['PDC_LUAD', 'Lung adenocarcinoma'],
                      ['PDC_MB', 'Medulloblastoma'],
                      ['PDC_PDAC', 'Pancreatic ductal adenocarcinoma'],
                      ['PDC_UCEC', 'Uterine corpus endometrial carcinoma'],
                    ]}
                    noWrapCols={[0]}
                  />
                  <Title level={5}>Data processing</Title>
                  <ul style={{ fontSize: 13, lineHeight: 2 }}>
                    <li><Text strong>Feature → gene mapping.</Text> Proteomics features are reported under UniProt
                      protein accessions (NP_ format) and mapped to standard gene symbols via a curated UniProt→HGNC
                      mapping, so all layers can be queried by gene.</li>
                    <li><Text strong>Sample → cancer resolution.</Text> CPTAC naming conventions (case-based and
                      study-specific identifiers) resolved to the correct cancer type and, where applicable, to the same
                      patient identifier used by the other layers.</li>
                    <li><Text strong>Per-cancer matrices.</Text> Each layer is provided as a per-cancer feature × sample
                      matrix restricted to that cancer type, so protein / phosphosite / acetylation / glycosylation /
                      ubiquitination levels are queryable for the same samples.</li>
                    <li><Text strong>Copy number.</Text> Gene-level copy-number calls integrated from two complementary
                      sources (Broad Institute and WGS-based calls) and provided per cancer type, giving a uniform,
                      queryable view of copy-number status alongside the proteomics layers.</li>
                    <li><Text strong>Clinical.</Text> PDC case/patient records merged and harmonized — gender, age, race,
                      ethnicity, vital status, pT/pN/pM, clinical stage, grade and disease state as unified queryable
                      fields; OS and PFI as standardized status + time (months); drug treatment and clinical response
                      where available; common "unknown / not reported" notations removed.</li>
                    <li><Text strong>Unified representation.</Text> Every cancer type is stored in the same per-cancer
                      schema (proteome, phosphoproteome, acetylome, glycoproteome, ubiquitylome, copy number and
                      clinical data), so the same queries and analyses can be applied to all 11 cancer types.</li>
                  </ul>
                </>
              ),
            },
          ]}
        />
      </div>

      {/* Hub 5 — Integrative Hub */}
      <div id="an-ds-int" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-ds-int') ? ['an-ds-int'] : []}
          onChange={(keys) => toggleGroup('an-ds-int', keys)}
          items={[
            {
              key: 'an-ds-int',
              label: groupLabel('an-ds-int', 'Integrative Hub — single-cell & spatial transcriptomics'),
              children: (
                <>
                  <Title level={5}>Data sources</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    The Integrative Hub unifies <Text strong>single-cell RNA-seq (scRNA)</Text> and
                    <Text strong> spatial transcriptomics</Text> across five cancer projects (ccRCC, CRC, ESCC,
                    head & neck, gastric) into <Text strong>37 integrative datasets</Text> (15 scRNA + 22 spatial) holding 4.49 million
                    single cells and 22.2 million spatial spots. All datasets come from public repositories —
                    NCBI GEO (GSE accessions), ArrayExpress / BioStudies (E-MTAB accessions), CZ CELLxGENE and
                    published studies' public data; datasets available only from the original publication's supplementary
                    data are noted with their PMID (e.g. Li 2022, <Text code>Cancer Cell</Text>, PMID 36423636;
                    CosMx SMI, PMID 39639369).
                  </Paragraph>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>scRNA databases.</Text> ccRCC ICB (Li2022 + Krishna2021 + GSE264586; 69 samples,
                    283,353 cells), CRC (8 GSE datasets; 629,017 cells), ESCC (6 GSE datasets; 402,172 cells), HNSCC /
                    OPSCC / NPC (8 shared head & neck datasets partitioned by subtype; 804,302 / 144,997 / 157,181
                    cells) and STAD (12 GSE datasets; 786,703 cells).
                  </Paragraph>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Spatial databases.</Text> ccRCC
                    (7 sources: E-MTAB-12767, GSE250163, GSE175540, GSE210041, Liu2022 Slide-seq, Li2022 Visium, CosMx
                    SMI; 596,659 units), CRC (Visium / Xenium / Visium HD / CosMx; 3,774,460 units), CRC mouse
                    (GSE284989mus, GSE260797mus; 443,716), ESCC (Visium HD — PRJCA039752 (NGDC), PMID 41355948;
                    575,671), HNSCC (Visium / Xenium; 2,203,902),
                    NPC (GSE206245; 23,320), OPSCC (GSE300147 Xenium; 1,186,916), OSCC (GSE208253, GSE321832; 35,965),
                    GIST (GSE203612; 5,117) and STAD (GSE251950; 32,291). Platforms: 10x Visium / Visium HD (8 µm
                    bins) / Xenium, NanoString CosMx SMI, and Slide-seq, with fresh-frozen and FFPE preparations.
                  </Paragraph>
                  <Title level={5}>Integrative dataset catalog</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Single-cell RNA-seq databases</Text> — datasets (GSE / E-MTAB accessions or publication
                    PMID), samples and cells:
                  </Paragraph>
                  <CatalogTable maxHeight={300}
                    columns={['Integrative Dataset', 'Datasets', 'Samples', 'Cells']}
                    rows={[
                      ['ccRCC_scRNA_ICB', 'Li2022 (39; PMID 36423636) · Krishna2021 (18) · GSE264586 (12)', '69', '283,353'],
                      ['colonrectal_CRC_scRNA', 'GSE188711 · GSE196965 · GSE201348 · GSE205506 · GSE221575 · GSE222300 · GSE231559 · GSE232525', '278', '629,017'],
                      ['escc_scRNA', 'GSE145370 · GSE160269 · GSE188900 · GSE196756 · GSE203115 · GSE221561', '170', '402,172'],
                      ['headneck_HNSCC_scRNA', 'GSE182227 · GSE301741 · GSE296954 · GSE162025 · GSE286827 · GSE226620 · GSE234933 · GSE181919', '312', '804,302'],
                      ['headneck_OPSCC_scRNA', 'same 8 head & neck datasets (OPSCC partition)', '312', '144,997'],
                      ['headneck_NPC_scRNA', 'same 8 head & neck datasets (NPC partition)', '312', '157,181'],
                      ['stomach_stad_scRNA', 'GSE134520 · GSE150290 · GSE163558 · GSE167297 · GSE183904 · GSE184198 · GSE188895 · GSE189926 · GSE206785 · GSE222859 · GSE234129 · GSE249874', '268', '786,703'],
                    ]}
                    noWrapCols={[0]}
                  />
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Spatial transcriptomics databases</Text> — datasets × technology, samples and spatial
                    units (spots / cells / bins):
                  </Paragraph>
                  <CatalogTable maxHeight={360}
                    columns={['Integrative Dataset', 'Datasets × technology', 'Samples', 'Spatial units']}
                    rows={[
                      ['ccRCC_spatial', 'E-MTAB-12767 · GSE250163 · GSE175540 · GSE210041 (Visium) · Liu 2022 (Slide-seq V2, CELLxGENE) · Li 2022 (Visium; PMID 36423636) · CosMx SMI (PMID 39639369)', '130', '596,659'],
                      ['colonrectal_CRC_spatial', 'GSE217414 · GSE267401 · GSE280313 · GSE283052 (Visium) · GSE280314 (Xenium) · GSE280315 (Visium HD) · GSE303070 (CosMx SMI)', '53', '3,774,460'],
                      ['colonrectal_mus_spatial', 'GSE284989mus (Visium) · GSE260797mus (Slide-seq)', '32', '443,716'],
                      ['escc_spatial', 'Visium HD — PRJCA039752 (NGDC), PMID 41355948', '4', '575,671'],
                      ['headneck_HNSCC_spatial', 'GSE181300 · GSE301720 · GSE251926 (Visium) · GSE321832 · GSE263498 (Xenium)', '41', '2,203,902'],
                      ['headneck_NPC_spatial', 'GSE206245 (Visium)', '12', '23,320'],
                      ['headneck_OPSCC_spatial', 'GSE300147 (Xenium)', '18', '1,186,916'],
                      ['headneck_OSCC_spatial', 'GSE208253 · GSE321832 (Visium)', '14', '35,965'],
                      ['stomach_gist_spatial', 'GSE203612', '2', '5,117'],
                      ['stomach_stad_spatial', 'GSE251950', '10', '32,291'],
                    ]}
                    noWrapCols={[0]}
                  />
                  <Title level={5}>Data processing</Title>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Single-cell RNA-seq (scRNA)</Text> — a standard Seurat-based workflow applied per cancer
                    project; datasets that already carry author cell-type labels use those labels directly:
                  </Paragraph>
                  <ol style={{ fontSize: 13, lineHeight: 2, paddingLeft: 20 }}>
                    <li><Text strong>Data reading.</Text> Datasets are read from their native formats — 10x Genomics
                      matrices (MTX or HDF5), plain-text count matrices, or pre-built Seurat objects — and converted to
                      a common per-dataset Seurat object with standardized cell barcodes and gene symbols.</li>
                    <li><Text strong>Quality control (QC1).</Text> Low-quality cells are filtered with consistent
                      thresholds: 200–10,000 detected genes, ≥500 UMI counts, ≤20% mitochondrial reads and ≤40%
                      ribosomal reads.</li>
                    <li><Text strong>Normalization & integration.</Text> Per-dataset log-normalization, followed by
                      <Text strong> Harmony</Text> batch integration (30 dimensions) to remove dataset/batch effects
                      before joint clustering (resolution 0.3).</li>
                    <li><Text strong>Clustering & annotation.</Text> Initial broad clusters are annotated to a top-level
                      cell type (epithelial / T / B / NK / myeloid / fibroblast / endothelial, etc.) using marker genes;
                      each lineage is then sub-clustered (resolution 0.5) and refined into a fine-grained subtype,
                      yielding two annotation levels: a broad cell type and a fine subtype.</li>
                    <li><Text strong>Second QC (QC2).</Text> An expert-reviewed, marker-based quality decision at the
                      subcluster level: for every fine subcluster an evidence table is produced automatically — its top
                      marker genes (ranked by Wilcoxon rank-sum AUC via presto; log fold-change &gt; 0.25 and expressed in
                      &gt; 5% of cells), its cell count, and its 5 nearest UMAP cluster centroids (to flag poorly separated
                      / redundant clusters); a curator assigns the fine cell-type label and a keep/drop decision.
                      Subclusters judged to be artifacts, doublets, poorly separated or of low biological plausibility
                      are excluded; cell types known to reflect tissue contamination (e.g. hepatocytes from adjacent
                      liver tissue) are automatically dropped regardless of subcluster (retained in the metadata,
                      flagged, for audit); cells that were not subclustered (rare, unknown or pooled types) are retained
                      with their broad cell-type label.</li>
                    <li><Text strong>Annotation strategy.</Text> Datasets with author-provided annotations (e.g. the
                      head & neck cohort) have their original labels mapped and used directly, so no re-clustering is
                      performed for those samples; the other datasets are annotated by the marker-driven workflow
                      above.</li>
                    <li><Text strong>Export.</Text> For each project the final object is exported as cell metadata,
                      global UMAP and per-lineage sub-UMAP coordinates, the gene list and a sparse count matrix.</li>
                    <li><Text strong>Database build.</Text> Each project is assembled into per-cancer databases in a
                      compact, compressed format; head & neck samples are partitioned by disease subtype into separate
                      databases.</li>
                    <li><Text strong>Clinical harmonization.</Text> Sample-level clinical fields (disease, tissue, site,
                      HPV status, treatment, response, etc.) are standardized and stored together with a description of
                      each field.</li>
                  </ol>
                  <Paragraph style={{ fontSize: 13 }}>
                    <Text strong>Spatial transcriptomics (spRNA)</Text> — a technology-aware pipeline: each platform has
                    its own file format, coordinate system and annotation strategy, but all are merged into the same
                    database schema:
                  </Paragraph>
                  <ol style={{ fontSize: 13, lineHeight: 2, paddingLeft: 20 }}>
                    <li><Text strong>Data preparation (per technology).</Text> Visium: raw HDF5 / MTX count matrices and
                      spot coordinates are extracted, with large image files excluded (only molecular data and
                      coordinates retained); Visium HD: high-definition 8 µm bins are read from position files; Xenium:
                      cell-segmentation output (per-cell counts + coordinates) is extracted; CosMx SMI: cell-level
                      expression and coordinates are exported with the assay's built-in cell-type predictions; Slide-seq:
                      bead-based spatial expression is mapped from bead location files.</li>
                    <li><Text strong>Per-source database build.</Text> Each dataset is built independently into its own
                      intermediate database, so a failure only requires re-running that source.</li>
                    <li><Text strong>Cell-type annotation.</Text> RCTD (Robust Cell Type Decomposition) estimates
                      per-spot cell-type proportions for spot-based 10x platforms, using the project's own matched scRNA
                      atlas as a 33 cell-type reference; the dominant type is used as the unit's cell-type label. Visium
                      HD / Xenium / mouse units are annotated with curated marker genes; CosMx retains the assay's
                      built-in predictions. Original / source annotations are always preserved in a separate raw
                      column.</li>
                    <li><Text strong>Clinical harmonization.</Text> Per-dataset clinical metadata are parsed from GEO
                      series metadata and paper files into a common schema (disease, tissue, stage, grade, treatment,
                      response, etc.).</li>
                    <li><Text strong>Merge.</Text> All per-source databases are merged into one per-project database
                      with a global re-identification of spatial units (mapped through barcode + sample).</li>
                    <li><Text strong>Cell-type fractions.</Text> For spot-based 10x platforms, the RCTD cell-type
                      proportion matrix is stored per spatial unit (row-normalized, 33 cell types).</li>
                    <li><Text strong>Spatial adjacency.</Text> A spatial neighbor graph is computed by Delaunay
                      triangulation of unit coordinates, with edges truncated at twice the median edge length, so each
                      unit links to its spatially adjacent neighbors (used for neighborhood / niche analyses).</li>
                    <li><Text strong>Compact storage.</Text> Expression data are stored in a compact, compressed sparse
                      format to keep database sizes manageable; images are large and not needed for quantitative
                      analysis, so only the molecular data (counts) and spatial coordinates are retained.</li>
                    <li><Text strong>Quality assurance.</Text> Automated quality checks verify coordinates, annotation
                      consistency and overall data integrity.</li>
                  </ol>
                </>
              ),
            },
          ]}
        />
      </div>
    </div>

    <Divider />

    {/* ── Core logic ── */}
    <div id="an-logic" style={{ scrollMarginTop: 80 }}>
      <Title level={4}>Core Logic: How a Comparison Is Built</Title>
      <Paragraph>
        Every test contrasts a <Text strong>High</Text> group against a <Text strong>Low</Text> group of patients.
        Both sides of the comparison are derived deterministically:
      </Paragraph>
      <Title level={5}>Omics grouping (the "High / Low" omics groups)</Title>
      <ul style={{ fontSize: 13, lineHeight: 2 }}>
        <li><Text strong>Expression / methylation / proteomics</Text> — median split of the omics value across patients
          (<Text code>≥ median</Text> → High, <Text code>&lt; median</Text> → Low). A single gene is grouped directly.</li>
        <li><Text strong>Copy-number alteration (CNA)</Text> — amp (<Text code>≥ +1</Text>) vs del (<Text code>≤ −1</Text>) vs
          neutral; genes with <Text code>&lt; 5%</Text> altered samples are skipped; High is the dominant alteration class
          (amp or del), Low the rest.</li>
        <li><Text strong>Mutation (MUT)</Text> — mutated = High, wild-type = Low. With ≥ 2 genes three modes are offered:
          <Text strong>Independent</Text> (any gene mutated), <Text strong>Co-occurrence</Text> (all genes mutated),
          <Text strong>Mutual-exclusion</Text> (exactly one mutated).</li>
        <li><Text strong>Multi-gene signature (≥ 2 genes)</Text> — each gene is z-score standardized across all samples
          (<Text code>(v − μ)/σ</Text>, requiring n ≥ 10 and non-degenerate variance), the per-sample mean of the genes'
          z-scores forms a signature, then a median split makes the High / Low groups. This is the default when more than
          one gene is selected.</li>
      </ul>
      <Title level={5}>Clinical / variable grouping (the "High / Low" clinical groups)</Title>
      <ul style={{ fontSize: 13, lineHeight: 2 }}>
        <li><Text strong>Survival endpoints</Text> (OS / DSS / PFI) — handled by Cox regression and Kaplan-Meier instead of a 2×2 split.</li>
        <li><Text strong>Treatment response</Text> (<Text code>therapy:XXX</Text>) — responders (CR/PR) = High vs non-responders (SD/PD) = Low.</li>
        <li><Text strong>Continuous clinical fields</Text> (TMB, Age, BMI, NLR, tumor purity, MSI score, …) — median split with
          explicit cut-off labels (<Text code>Low (&lt;x)</Text> / <Text code>High (≥x)</Text>).</li>
        <li><Text strong>Rule-based clinical fields</Text> (pT/pN/pM, stage, grade, ER/PR/HER2, HPV, MSI-type, smoking, …) —
          the clinically "high-risk / positive" category defines High (e.g. T3-4 vs T1-2, ER+ vs ER−).</li>
        <li><Text strong>Signature scores</Text> (purity, HRD, RNAss, immune signatures, …) — median split.</li>
        <li><Text strong>MSigDB pathway gene sets</Text> (ssGSEA activity) — median split.</li>
        <li><Text strong>Other categorical variables</Text> — one group per category, each category tested one-vs-others
          (category = High, the rest = Low).</li>
      </ul>
      <Title level={5}>Sample → patient mapping</Title>
      <Paragraph style={{ fontSize: 13, marginBottom: 0 }}>
        Analyses run at the <Text strong>patient level</Text>. GDC normal samples (tissue code <Text code>≥ 10</Text> in the
        TCGA barcode, e.g. <Text code>-11</Text>) are excluded, and TCGA aliquot IDs are reduced to 12-character patient
        barcodes; PDC/TARGET IDs are normalized to their patient form. Survival, clinical and omics values are all joined on
        this patient key.
      </Paragraph>
    </div>

    <Divider />

    {/* ── Statistical methods ── */}
    <div id="an-stats" style={{ scrollMarginTop: 80 }}>
      <Title level={4}>Statistical Methods</Title>
      <Card size="small" style={{ marginBottom: 12, background: '#fafafa' }}>
        <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #e2e6ed' }}>
              <th style={{ padding: 6, textAlign: 'left', width: 210 }}>Question</th>
              <th style={{ padding: 6, textAlign: 'left', width: 190 }}>Test</th>
              <th style={{ padding: 6, textAlign: 'left' }}>Details</th>
            </tr>
          </thead>
          <tbody>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}>Omics High vs clinical High/Low</td>
              <td style={{ padding: 6 }}><Text strong>Fisher exact (two-sided)</Text></td>
              <td style={{ padding: 6 }}>2×2 table <Text code>[[omicsLow&amp;clinLow, omicsLow&amp;clinHigh], [omicsHigh&amp;clinLow, omicsHigh&amp;clinHigh]]</Text>; odds ratio = ad/bc; zero cells get a Haldane-Anscombe +0.5 correction; 95% CI via the log method. Requires n ≥ 4 and both rows non-zero.</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}>Survival difference</td>
              <td style={{ padding: 6 }}><Text strong>Univariate / multivariate Cox PH + log-rank</Text></td>
              <td style={{ padding: 6 }}>Cox proportional-hazards (lifelines) gives HR and 95% CI; log-rank test gives the P value. Requires ≥ 10 patients and ≥ 1 event. A multivariate (adjusted) panel additionally fits one model per gene together with the selected clinical variables (computed in-process with lifelines — no R runtime).</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}>Group difference (boxplot)</td>
              <td style={{ padding: 6 }}><Text strong>Kruskal-Wallis</Text></td>
              <td style={{ padding: 6 }}>Non-parametric comparison of omics values across clinical groups; each group needs ≥ 5 samples.</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}>Multiple testing</td>
              <td style={{ padding: 6 }}><Text strong>Benjamini-Hochberg FDR</Text></td>
              <td style={{ padding: 6 }}>Applied across the tested variables (per gene) whenever a MSigDB collection is expanded into many gene sets; monotonicity enforced, values capped at 1.</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}>Clin–clin association</td>
              <td style={{ padding: 6 }}><Text strong>Cramér's V / Spearman ρ / η²</Text></td>
              <td style={{ padding: 6 }}>Categorical×categorical → Cramér's V (χ²-based); continuous×continuous → Spearman; categorical×continuous → η² with one-way ANOVA P. Requires ≥ 20 shared patients.</td>
            </tr>
            <tr>
              <td style={{ padding: 6 }}>Gene–gene co-expression</td>
              <td style={{ padding: 6 }}><Text strong>Spearman ρ + hierarchical clustering</Text></td>
              <td style={{ padding: 6 }}>Pairwise Spearman correlations; rows/columns reordered by average-linkage hierarchical clustering on distance 1−|ρ|. Requires ≥ 10 shared samples per pair.</td>
            </tr>
            <tr>
              <td style={{ padding: 6 }}>ROC discrimination</td>
              <td style={{ padding: 6 }}><Text strong>AUC / ROC</Text></td>
              <td style={{ padding: 6 }}>Receiver-operating-characteristic curves with the area under the curve (AUC); each analysed gene is scored against every binary clinical variable (High vs Low). AUC near 1 = strong discrimination, 0.5 = chance.</td>
            </tr>
            <tr>
              <td style={{ padding: 6 }}>Tumor vs normal omics</td>
              <td style={{ padding: 6 }}><Text strong>Mann-Whitney U (two-sided)</Text></td>
              <td style={{ padding: 6 }}>Side panel next to the boxplot comparing tumor against normal samples (continuous omics layers only: expression / methylation / proteomics; CNA and MUT are categorical and excluded). Requires ≥ 3 samples per group.</td>
            </tr>
            <tr>
              <td style={{ padding: 6 }}>Network co-expression</td>
              <td style={{ padding: 6 }}><Text strong>Spearman ρ + differential co-expression</Text></td>
              <td style={{ padding: 6 }}>Pairwise Spearman correlation (≥ 10 shared samples) builds the co-expression edges; with a clinical variable selected, differential co-expression <Text code>dcorr = corr(group X) − corr(not X)</Text> highlights context-dependent regulation (e.g. a pair co-expressed only in MSI-H tumours).</td>
            </tr>
            <tr>
              <td style={{ padding: 6 }}>Mutation co-occurrence / exclusivity</td>
              <td style={{ padding: 6 }}><Text strong>Fisher exact (two-sided) + BH-FDR</Text></td>
              <td style={{ padding: 6 }}>Every gene pair is tested on a patient-level 2×2 table (both / A only / B only / neither mutated); OR with a Haldane-Anscombe +0.5 correction keeps the ratio finite with zero cells. OR &lt; 1 = mutually exclusive, OR &gt; 1 = co-occurring. Shown in the Association tab when the omics layer is Mutation.</td>
            </tr>
          </tbody>
        </table>
      </Card>
    </div>

    <Divider />

    {/* ── Clinical variables & scores ── */}
    <div id="an-variables" style={{ scrollMarginTop: 80 }}>
      <Title level={4}>Clinical Variables &amp; Scores Explained</Title>
      <Paragraph>
        The Step-3 picker groups analyzable variables into three lists. Selecting a survival endpoint (OS / DSS / PFI)
        adds Cox regression + Kaplan-Meier to the result; everything else is tested as High vs Low as described above.
      </Paragraph>
      <ul style={{ fontSize: 13, lineHeight: 2 }}>
        <li><Text strong>Clinical / metadata fields</Text> — staging (pT/pN/pM, stage, grade), receptors (ER/PR/HER2),
          molecular markers (MSI, TMB, IDH, EGFR, PD-L1…), demographics (age, gender, race, smoking), treatment
          (therapy, drug, response), and follow-up. Continuous fields (TMB, Age, BMI, NLR, tumor purity, MSI score,
          mutation count, …) are median-split; categorical fields are tested one category at a time.</li>
        <li><Text strong>Signature scores</Text> (GDC hub) — a curated panel built from 16 TCGA pan-cancer resources:
          tumor <Text strong>purity / ploidy / WGD</Text> (ABSOLUTE), <Text strong>HRD</Text>, stemness (RNA/DNA),
          <Text strong>68 immune-infiltration signatures</Text>, TIMER2 infiltration estimates, neoantigen / pMHC /
          leukocyte estimates, 160 curated signatures, 1,387 PARADIGM pathway ssGSEA scores, and RPPA pathway /
          phospho-site scores. Each is median-split into High/Low.</li>
        <li><Text strong>Pathway gene sets · MSigDB ssGSEA</Text> (GDC hub) — ssGSEA pathway-activity scores from
          Xena's ssPathwayActivity resource, covering 9 collections (Hallmark, C1 positional, KEGG, Reactome, BioCarta,
          PID, GO-BP/CC/MF — tens of thousands of gene sets). Pick a collection, search, and select <Text strong>individual
          gene sets</Text>; each is median-split and tested as its own variable.</li>
      </ul>
    </div>

    <Divider />

    {/* ── Three-step wizard ── */}
    <div id="an-workflow" style={{ scrollMarginTop: 80 }}>
      <Title level={4}>Three-Step Wizard</Title>
      <ol>
        <li><Text strong>1. Dataset</Text> — browse or free-text-search the 640-dataset catalog and pick the one to analyze
          (the picker shows which omics layers each dataset provides and its sample count).</li>
        <li><Text strong>2. Omics &amp; Genes</Text> — choose the omics layer and add genes (≤ 50). A single gene is grouped
          directly (High vs Low); 2+ genes form an average z-score signature with a median split. Mutation (MUT) mode adds
          an independent / co-occurrence / mutual-exclusion test. Gene availability is checked live, and a
          <Tag>Gene Not Found?</Tag> lookup converts symbol / alias / Entrez / Ensembl / UniProt / RefSeq identifiers.</li>
        <li><Text strong>3. Clinical / Metadata</Text> — select clinical fields, signature scores, or individual pathway
          gene sets (≤ 10). Selecting a survival endpoint (OS / DSS / PFI) adds Cox regression + Kaplan-Meier curves.</li>
      </ol>
      <Paragraph>
        Click <UiBtn primary>Run Analysis</UiBtn> — the job runs <Text strong>asynchronously</Text> (usually
        within a minute; at most 4 jobs run concurrently, further ones wait in a FIFO queue). Results are kept for
        2 hours and also saved to your session's analysis history, where any previous run can be re-applied to the
        wizard.
      </Paragraph>
    </div>

    <Divider />

    {/* ── Analyse your own data (NAR: option to analyse user data) ── */}
    <div id="an-upload" style={{ scrollMarginTop: 80 }}>
      <Title level={4}>Analyse Your Own Data</Title>
      <Space size={8} wrap style={{ margin: '4px 0 10px' }}>
        <Button
          size="small" icon={<DownloadOutlined />}
          onClick={() => window.open('/clinomicscope/docs/upload-user-guide.pdf', '_blank', 'noopener,noreferrer')}
        >
          Upload guide (PDF · EN)
        </Button>
        <Button
          size="small" icon={<DownloadOutlined />}
          onClick={() => window.open('/clinomicscope/docs/upload-user-guide.zh-CN.pdf', '_blank', 'noopener,noreferrer')}
          title="Same guide in Simplified Chinese"
        >
          Upload guide (PDF · 中文)
        </Button>
      </Space>
      <Paragraph>
        Besides the curated catalog, the first wizard step offers an <Text strong>Upload your data</Text> tab that turns
        your own expression matrix (plus an optional clinical table) into a full analysis run — no registration, no data ever
        leaves your browser except to the server, where it is stored <Text strong>privately</Text> (never indexed or
        listed) and <Text strong>deleted automatically 2 hours</Text> after upload.
      </Paragraph>
      <Paragraph style={{ fontSize: 13 }}>
        <Text strong>Omics matrix (required, CSV/TSV):</Text> pick the <Text strong>omics level</Text> in the upload
        dialog — expression (Expr), DNA methylation (Meth, beta values 0–1), copy-number (CNA, GISTIC calls −2…2 or
        log2 ratio) or one of the proteomics layers (Prot / Phospho / Acetyl / Glyco / Ubi). Matrix rows are the
        features of that layer (gene symbols, or CpG probes for Meth) and columns the sample ids. Limits:
        5000 features × 2000 samples, at least 10 samples, file ≤ 5MB. Uploads are bulk-level only — single-cell and
        spatial transcriptomics uploads are not supported.
      </Paragraph>
      <Paragraph style={{ fontSize: 13 }}>
        <Text strong>Value transform.</Text> The quantification options are <Text strong>omics-specific</Text>: for
        expression, raw RNA-seq counts are <Text strong>depth-normalized to CPM</Text> (÷ sample total × 10⁶) and then
        log2(x+1) — otherwise sequencing depth would dominate every cross-sample statistic (all the tests are
        per-gene across samples, so CPM and TPM are equivalent here; gene length cancels out per gene). TPM / FPKM /
        RPKM are already depth-normalized, so only log2(x+1) applies. Proteomics layers (Prot / Phospho / Acetyl /
        Glyco / Ubi) use protein units instead — raw MS intensity gets log2(x+1), while already-log2 values (LFQ /
        iBAQ) and Z-score/scaled values are stored as-is (negatives kept). Meth (beta) and CNA (GISTIC) have fixed
        scales and need no choice. Everything is stored on the log2 scale; the platform does not normalise further —
        for cross-sample comparability, normalise (TPM / quantile) before uploading. The chosen transform is recorded
        with the upload for auditability.
      </Paragraph>
      <Paragraph style={{ fontSize: 13 }}>
        <Text strong>Clinical table (suggested, CSV/TSV):</Text> first column = sample ids (must match the matrix),
        remaining columns = features such as stage, grade, treatment or survival endpoints. Add <Text code>OS</Text> +
        <Text code>OS.months</Text> (or <Text code>DSS</Text>/<Text code>DSS.months</Text>, <Text code>PFI</Text>/
        <Text code>PFS.months</Text>) to enable Cox regression + Kaplan-Meier curves.
      </Paragraph>
      <Paragraph style={{ fontSize: 13 }}>
        After uploading, the wizard proceeds exactly as for a catalog dataset — the omics layer follows the level you
        uploaded, and the clinical picker lists your uploaded columns. Results appear in the same tabs; Network,
        Pathview and GSEA work on your data (they are gene-annotation driven, and GSEA ranks your own matrix against
        the same KEGG gene sets — expression layers only), while Spatial, scRNA and 3D Embedding show a
        <Text strong> "Not available for uploaded data"</Text> notice (they need dedicated spot / cell layouts or the
        precomputed embedding index).
      </Paragraph>
      <Paragraph style={{ fontSize: 13 }}>
        <Text strong>How your data is processed.</Text> The expression matrix and clinical table are treated exactly
        like a curated dataset before any statistic runs: raw counts / TPM are log2(x+1)-transformed unless you state
        they are already log2-normalized; sample ids are mapped to patients (TCGA-style 12-character barcodes
        truncated, other ids kept as-is); and clinical rows whose id does not match the matrix are ignored. All
        downstream statistics (Fisher / Cox / Kruskal-Wallis / log-rank / GSEA) are therefore identical to the
        curated datasets. Your data is stored privately, never indexed, and deleted automatically after 2 hours.
      </Paragraph>
    </div>

    <Divider />

    {/* ── Understanding results ── */}
    <div id="an-results" style={{ scrollMarginTop: 80 }}>
      <Title level={4}>Understanding Results</Title>
      <Paragraph>
        A finished job opens in <Text strong>15 tabs</Text>, one per analysis module. The tabs are grouped below by the
        <Text strong> chain of evidence</Text> they build: first ask <Text italic>"is this molecule associated with a
        clinical feature at all?"</Text>, then whether the association carries <Text strong>prognostic value</Text>,
        how the hit genes <Text strong>interact</Text>, which <Text strong>pathways</Text> they enrich, what happens at
        <Text strong>single-cell and spatial</Text> resolution, and finally how the whole cohort is
        <Text strong>structured</Text>. Use the overview table to find the tab that answers your question, then jump
        straight to it.
      </Paragraph>
      <Card size="small" style={{ marginBottom: 16, background: '#fafafa' }}>
        <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #e2e6ed' }}>
              <th style={{ padding: 6, textAlign: 'left', width: 130 }}>Tab</th>
              <th style={{ padding: 6, textAlign: 'left' }}>What it answers</th>
              <th style={{ padding: 6, textAlign: 'left', width: 150 }}>Omics layers</th>
              <th style={{ padding: 6, textAlign: 'left', width: 160 }}>Data it needs</th>
            </tr>
          </thead>
          <tbody>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-bubble" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-bubble'); }}>Bubble</a></td>
              <td style={{ padding: 6 }}>Association landscape across every gene × clinical combination</td>
              <td style={{ padding: 6 }}>Expr · Methy · CNV · MUT · Protein</td>
              <td style={{ padding: 6 }}>≥ 1 clinical variable</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-boxplot" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-boxplot'); }}>Boxplot</a></td>
              <td style={{ padding: 6 }}>Distribution of a gene across clinical groups</td>
              <td style={{ padding: 6 }}>Expr · Methy · Protein</td>
              <td style={{ padding: 6 }}>Any clinical variable</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-profile" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-profile'); }}>Profile</a></td>
              <td style={{ padding: 6 }}>Signature trend across ordered clinical levels</td>
              <td style={{ padding: 6 }}>Expr · Methy · Protein</td>
              <td style={{ padding: 6 }}>Ordered clinical variable</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-heatmap" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-heatmap'); }}>Heatmap</a></td>
              <td style={{ padding: 6 }}>Gene × clinical-group z-score pattern matrix</td>
              <td style={{ padding: 6 }}>All omics</td>
              <td style={{ padding: 6 }}>Any clinical variable</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-survival" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-survival'); }}>Survival</a></td>
              <td style={{ padding: 6 }}>Kaplan-Meier + Cox: does expression predict outcome?</td>
              <td style={{ padding: 6 }}>All omics</td>
              <td style={{ padding: 6 }}>OS / DSS / PFI endpoint</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-forest" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-forest'); }}>Forest</a></td>
              <td style={{ padding: 6 }}>Adjusted hazard ratios — independent prognostic factors</td>
              <td style={{ padding: 6 }}>All omics</td>
              <td style={{ padding: 6 }}>Survival + covariates</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-network" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-network'); }}>Network</a></td>
              <td style={{ padding: 6 }}>Prior interactions + in-dataset co-expression of hit genes</td>
              <td style={{ padding: 6 }}>All omics</td>
              <td style={{ padding: 6 }}>Optional clinical (dcorr)</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-association" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-association'); }}>Association</a></td>
              <td style={{ padding: 6 }}>Clin–clin association, co-expression, mutation co-occurrence</td>
              <td style={{ padding: 6 }}>All omics (MUT panel)</td>
              <td style={{ padding: 6 }}>≥ 2 variables</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-roc" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-roc'); }}>ROC</a></td>
              <td style={{ padding: 6 }}>Single-gene discrimination power (AUC)</td>
              <td style={{ padding: 6 }}>All omics</td>
              <td style={{ padding: 6 }}>Binary clinical / T vs N</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-gsea" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-gsea'); }}>GSEA</a></td>
              <td style={{ padding: 6 }}>Whole-transcriptome pathway enrichment (NES / FDR)</td>
              <td style={{ padding: 6 }}>Expr (ranking)</td>
              <td style={{ padding: 6 }}>Binary clinical group</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-pathview" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-pathview'); }}>Pathview</a></td>
              <td style={{ padding: 6 }}>KEGG pathway maps coloured by your omics values</td>
              <td style={{ padding: 6 }}>Expr · Methy · CNV</td>
              <td style={{ padding: 6 }}>—</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-scrna" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-scrna'); }}>scRNA</a></td>
              <td style={{ padding: 6 }}>Cell-type heterogeneity of a single-cell cohort</td>
              <td style={{ padding: 6 }}>scRNA datasets</td>
              <td style={{ padding: 6 }}>Clinical groups</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-spatial" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-spatial'); }}>Spatial</a></td>
              <td style={{ padding: 6 }}>Tissue structure, tumour–stroma interface, L–R, Moran's I</td>
              <td style={{ padding: 6 }}>Spatial datasets</td>
              <td style={{ padding: 6 }}>Clinical groups</td>
            </tr>
            <tr style={{ borderBottom: '1px solid #f0f2f5' }}>
              <td style={{ padding: 6 }}><a href="#an-tab-embedding" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-embedding'); }}>3D Embedding</a></td>
              <td style={{ padding: 6 }}>Whole-cohort transcriptome structure (PCA / UMAP)</td>
              <td style={{ padding: 6 }}>Expr only</td>
              <td style={{ padding: 6 }}>Clinical colouring</td>
            </tr>
            <tr>
              <td style={{ padding: 6 }}><a href="#an-tab-sankey" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-sankey'); }}>Sankey</a></td>
              <td style={{ padding: 6 }}>Patient flow across categorical clinical variables</td>
              <td style={{ padding: 6 }}>—</td>
              <td style={{ padding: 6 }}>≥ 4 categorical variables</td>
            </tr>
          </tbody>
        </table>
      </Card>
      <Paragraph style={{ fontSize: 13 }}>
        <Text strong>Where to start?</Text> New to a dataset? Run <a href="#an-tab-bubble" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-bubble'); }}>Bubble</a>
        first for the full association landscape, verify a hit in <a href="#an-tab-boxplot" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-boxplot'); }}>Boxplot</a>,
        check its prognosis in <a href="#an-tab-survival" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-survival'); }}>Survival</a>,
        then follow the mechanism (<a href="#an-tab-network" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-network'); }}>Network</a> →
        <a href="#an-tab-gsea" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-gsea'); }}>GSEA</a> →
        <a href="#an-tab-pathview" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-pathview'); }}>Pathview</a>).
        <Text strong>scRNA</Text> and <Text strong>Spatial</Text> only appear for Integrative Hub single-cell / spatial
        datasets (other datasets show an explanation page instead); <Text strong>3D Embedding</Text> is Expression-only;
        <Text strong>Sankey</Text> needs ≥ 4 categorical clinical variables.
      </Paragraph>
      <Paragraph style={{ fontSize: 13 }}>
        Every chart has <Text strong>SVG / PNG download buttons</Text> in its top-right corner (publication-ready, white
        background, vector export; the server-rendered Pathview maps export as SVG, and the canvas-rendered 3D
        embedding exports as PNG only), and every tab carries a one-line biological interpretation note.
      </Paragraph>

      {/* Group 1 — Core statistics */}
      <div id="an-res-core" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-res-core') ? ['an-res-core'] : []}
          onChange={(keys) => toggleGroup('an-res-core', keys)}
          items={[
            {
              key: 'an-res-core',
              label: groupLabel('an-res-core', 'Results · Core Statistics'),
              children: (
                <>
                  <Paragraph style={{ fontSize: 13 }}>
                    Single-gene views that answer the first question — <Text italic>is my gene (or signature) associated with a
                    clinical feature at all?</Text> Four complementary views: the scatter of all tested associations (Bubble),
                    per-group distributions (Boxplot), the ordered trend (Profile) and the full gene × group matrix (Heatmap).
                  </Paragraph>
                  <div style={{ marginBottom: 8 }}>
                    <TabChip id="an-tab-bubble" label="Bubble" />
                    <TabChip id="an-tab-boxplot" label="Boxplot" />
                    <TabChip id="an-tab-profile" label="Profile" />
                    <TabChip id="an-tab-heatmap" label="Heatmap" />
                  </div>
                  <Title level={5} id="an-tab-bubble" style={{ scrollMarginTop: 80 }}>Bubble — association radar</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>What it answers.</Text> Which of the genes you queried associate with which clinical features —
          across every tested combination at once. One bubble = one gene × clinical-variable test; the whole plot is a
          single-screen map of "is anything here associated with anything?".
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>When to use it.</Text> First tab to open on a new dataset. It is a hypothesis-generation view:
          scan the landscape, pick the strongest signals, then verify each one in the distribution (Boxplot), trend
          (Profile), prognosis (Survival / Forest) and mechanism (Network / GSEA) tabs.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>How it works.</Text> Every gene is split High / Low (median split, or the CNA / MUT grouping
          rules) and tested against each clinical variable with a two-sided <Text strong>Fisher exact</Text> test on
          the 2×2 table (odds ratio + 95% CI, Haldane-Anscombe +0.5 correction for zero cells). Survival endpoints are
          tested with <Text strong>Cox</Text> instead (HR, likelihood-ratio P). All P values of a run are corrected together
          with Benjamini-Hochberg <Text strong>FDR</Text> across every gene × clinical test (multi-level variables
          contribute one test per level, so those are corrected too). See <a href="#an-stats" onClick={(e) => { e.preventDefault(); scrollToId('an-stats'); }}>Statistical Methods</a> for
          the full test table.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>What data it needs.</Text> Any omics layer (Expression · Methylation · CNA · Mutation · Protein ·
          Phospho · …) and at least one analyzable clinical variable (binary, ordered, or a continuous field that can be
          median-split). With no clinical variable selected, this tab shows an explanation page instead of a chart.
          Jobs are capped at 50 genes × 10 clinical variables (≤ 500 combinations).
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element, top to bottom.</Text> When a job finishes you land on the
          results card, which is the frame for all 15 tabs:
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Results header</Text> — the card title reads
            <Text code>Results — TCGA-KIRC · Expression</Text> (dataset · omics layer). Next to it: one gene tag
            (<Text code>VEGFA</Text>) or <Text code>N genes (z-score)</Text> when you queried 2+ genes (they are merged
            into an average-z-score signature), then one blue tag per clinical variable you selected. This header is
            the "what am I looking at" line — check it first, especially which omics layer and which grouping mode
            (single gene vs signature) the results were computed with.</li>
          <li><Text strong>Tab bar</Text> — 15 tabs (Bubble · Network · Boxplot · Profile · Survival · Forest · Sankey ·
            Heatmap · Association · ROC · GSEA · Pathview · Spatial · scRNA · 3D Embedding). The active tab's panel is
            below; tabs that don't apply to your dataset (e.g. Spatial for a bulk cohort) show an explanation instead
            of a chart.</li>
          <li><Text strong>AbbrTip</Text> — the small "Abbr" chip on the right: one line defining the key abbreviations
            used in this tab (hover it).</li>
          <li><Text strong>Palette</Text> — the colour-scheme dropdown <UiPalette /> (Default and journal-friendly
            palettes). It recolours this tab's chart instantly; every exported image keeps the chosen palette.</li>
          <li><Text strong>Biological interpretation</Text> — the collapsible panel (lightbulb icon, open by default):
            what this analysis asks, what a significant result means, and below it an <Text strong>example figure</Text>
            of this exact chart type with a caption quoting real numbers, so you know what you're looking at before
            your own plot renders. The green alert under it (when present) summarises <Text strong>your</Text> run's
            key finding (e.g. "2 significant associations (FDR&lt;0.05) — strongest: VEGFA × grade (OR=0.578,
            FDR=0.0021)").</li>
        </ul>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '12px 20px', margin: '6px 0 10px', padding: '10px 12px', border: '1px dashed #c9d4e2', borderRadius: 8, background: '#f7fafd' }}>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>① Results header — title, gene tag, clinical tags</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span style={{ ...shadowChip, padding: '3px 10px', fontWeight: 600, color: '#1a5276', borderRadius: 6 }}>Results — TCGA-KIRC · Expression</span>
              <UiTag color="#1a5276">1 gene (z-score)</UiTag>
              <UiTag color="#c0392b">grade</UiTag>
              <UiTag color="#27ae60">OS</UiTag>
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>② Tab bar — the active tab's panel renders below</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              {['Bubble', 'Network', 'Boxplot', 'Profile', 'Survival', 'Forest', 'Sankey', 'Heatmap', 'Association', 'ROC', 'GSEA', 'Pathview', 'Spatial', 'scRNA', '3D'].map((t) => <UiTab key={t} label={t} active={t === 'Bubble'} />)}
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>③ Right side of the tab bar</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiTag>Abbr</UiTag>
              <UiPalette />
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>④ Banner buttons on each chart card</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiHelpTip />
              <UiBtn>SVG</UiBtn>
              <UiBtn>PNG</UiBtn>
              <span style={{ fontSize: 11.5, color: '#8c8fa3' }}>top-right corner of every panel</span>
            </div>
          </div>
        </div>
        <Paragraph style={{ fontSize: 13, marginBottom: 4 }}>
          The <Text strong>Bubble chart</Text> itself — five visual channels, all encoding the same table below:
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>X axis (columns)</Text> — one column per clinical variable, e.g. grade, stage, OS. Columns
            are ordered by <Text strong>biological group</Text> — Stage / Pathology → Molecular Markers → Immune →
            Treatment → Patient Traits → Survival — with an empty spacer column between groups, so related tests sit
            next to each other instead of alphabetical clutter. Column order is fixed; the label under each column is
            the display name of the clinical variable.</li>
          <li><Text strong>Y axis (height)</Text> — <Text code>-log10(FDR)</Text>: the more significant the association,
            the higher the bubble. FDR = 0.05 (the dashed line) sits at height 1.3; FDR = 0.01 at 2; FDR = 0.001 at 3.
            The axis is capped at 10 — any bubble that would go higher is drawn at height ≈ 10 with a small upward
            jitter and is marked "capped" in its hover tooltip (this keeps extreme hits from stretching the plot).</li>
          <li><Text strong>Bubble size</Text> — <Text code>|log2(OR)|</Text> (the effect size, ignoring direction): a
            bigger bubble means a stronger odds ratio, e.g. OR 0.5 or 2 both give |log2| = 1. Size only encodes
            strength, never significance — a tiny bubble can be highly significant (a large OR with a small sample
            gives a wide CI but still significant).</li>
          <li><Text strong>Bubble colour</Text> — significance + direction: <Text strong>red</Text> = OR &gt; 1 (the
            omics-high group is enriched in the second clinical level), <Text strong>blue</Text> = OR &lt; 1 (depleted),
            <Text strong>grey</Text> = not significant (FDR ≥ 0.05). The two shades of each colour distinguish
            FDR &lt; 0.01 (dark) from 0.01–0.05 (light). This is the legend row above the chart
            (Up · FDR&lt;0.01 / Up · 0.01–0.05 / Down · FDR&lt;0.01 / Down · 0.01–0.05 / Not significant, plus the
            "Bubble size = |log2(OR)|" note).</li>
          <li><Text strong>+ / − sign inside the bubble</Text> — the direction of the odds ratio: <Text code>+</Text>
            = OR &gt; 1, <Text code>−</Text> = OR &lt; 1. The caption under the legend spells out the exact reading:
            the high omics group is enriched in the <Text strong>latter</Text> clinical level of the 2×2 table (+)
            or the <Text strong>former</Text> (−) — e.g. "VEGFA-high × grade (G1–2 vs G3–4), −" means VEGFA-high
            patients are over-represented among G1–2. Hover the bubble to see the exact clinical level.</li>
          <li><Text strong>Hover tooltip</Text> — the full statistical readout of one test: gene · clinical variable,
            the direction line (e.g. "Expression High ↔ G3-4 (OR&gt;1)" — which exact clinical level the high group
            is compared against), OR with its 95% CI, FDR, -log10(FDR) (with a "capped" marker when applicable) and
            log2(OR). This is the single most informative element in the tab — hover is not decoration.</li>
          <li><Text strong>SVG / PNG buttons</Text> — top-right corner of the chart: export the plot as vector SVG
            (publication-ready, white background) or PNG. The downloaded file is named
            <Text code>analysis-association-enrichment.svg</Text>.</li>
        </ul>
        <Paragraph style={{ fontSize: 13, marginBottom: 4 }}>
          Below the chart, the <Text strong>sortable results table</Text> — one row per gene × clinical test:
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Gene</Text> — the gene symbol (or probe id for methylation).</li>
          <li><Text strong>Omics</Text> — the omics layer (Expression / Methylation / CNA / Mutation / Protein …).</li>
          <li><Text strong>Clinical</Text> — the clinical variable tested.</li>
          <li><Text strong>P</Text> — the raw p-value (Fisher exact for categorical variables, Cox likelihood-ratio
            for survival endpoints); red when &lt; 0.05.</li>
          <li><Text strong>FDR</Text> — Benjamini-Hochberg adjusted p-value across the clinical variables tested (per
            gene); red when &lt; 0.05. This is the number the chart's dashed line and bubble colours use.</li>
          <li><Text strong>OR / HR</Text> — the odds ratio (Fisher) or hazard ratio (Cox) with its 95% confidence
            interval, e.g. <Text code>0.578 [0.41, 0.82]</Text>. A CI that excludes 1 is significant.</li>
          <li><Text strong>2x2 table</Text> — hover to see the raw contingency table (Fisher) or the Cox summary:
            the actual patient counts behind the test, e.g.
            <Text code>ExprLow in G1-2:90; ExprLow in G3-4:140; ExprHigh in G1-2:158; ExprHigh in G3-4:150; N:530</Text>.
            Always sanity-check this before quoting a result — it tells you exactly which groups were compared and
            how many patients each.</li>
          <li>Every column header is sortable (click to sort); the table paginates at 10 rows with a total counter
            (e.g. "12 rows").</li>
        </ul>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> No clinical variables selected → this tab shows an explanation page
          instead of a chart (there is nothing to test against). A clinical variable with too few patients in a group
          is skipped automatically (Fisher needs n ≥ 4) — skipped pairs simply don't appear. While the job runs you see
          the wizard progress bar; the results card appears when it finishes.
        </Paragraph>
        <img src="/clinomicscope/docs/analysis-association-enrichment.svg" alt="Bubble plot of the TCGA-KIRC VEGFA run — gene × clinical association bubbles with an FDR = 0.05 dashed line" style={{ width: '100%', maxWidth: 820, border: '1px solid #e2e6ed', borderRadius: 8, margin: '4px 0 4px' }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The Bubble tab for the worked example below: TCGA-KIRC, VEGFA × grade / stage / OS. Each bubble = one gene × clinical test (size = |log2 OR|, colour = direction and FDR, sign = OR direction); the dashed line is FDR = 0.05.</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Reading the results — worked example.</Text> Running <Text code>TCGA-KIRC</Text> (kidney renal
          clear cell carcinoma, 530 patients) with <Text strong>VEGFA</Text> × <Text strong>grade</Text>
          (ISUP grade 1–2 vs 3–4) gives OR = <Text strong>0.578</Text> (95% CI 0.41–0.82), P = FDR =
          <Text strong>0.0021</Text>: the 2×2 table is 90 (VEGFA-low, G1–2) / 140 (VEGFA-low, G3–4) vs 158 (VEGFA-high,
          G1–2) / 142 (VEGFA-high, G3–4). Because OR &lt; 1, high VEGFA expression is <Text strong>enriched in
          lower-grade tumours</Text> — an interesting, dataset-true finding (not every "oncogene" behaves as a
          textbook oncogene; ccRCC's VHL–HIF biology is nuanced). In the same run VEGFA × stage IV gives OR = 0.445
          (P = 0.001). Always read the sign of the bubble (red / "+" = OR &gt; 1) and remember that FDR is computed
          across all tested gene × variable pairs — the more you test, the stricter the bar.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>In your own research.</Text> Use Bubble to shortlist candidates: OR with a tight CI and FDR
          &lt; 0.05, ideally consistent across two related variables (e.g. grade and stage). Take the candidates to
          Boxplot / Profile for distribution checks, to Survival / Forest for prognostic value, and to GSEA / Network
          for mechanism. In a paper, report the odds ratio, 95% CI, P / FDR and the exact group definition (e.g.
          "median split of log2(TPM+1) expression; G3–4 vs G1–2") so the analysis is reproducible.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Limits.</Text> The bubble view shows significance and direction at a glance, but the exact effect
          size lives in the table; FDR &gt; 0.05 does not mean "no association" (the median-split grouping choice can
          hide non-monotone effects, and small groups shrink power). The y-axis cap hides extreme -log10(FDR) values
          (marked in the hover).
        </Paragraph>
        <Title level={5} id="an-tab-boxplot" style={{ scrollMarginTop: 80 }}>Boxplot — distribution check</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text> Top to bottom:
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Clinical variable dropdown</Text> — top-left, full-width (max 360 px). It lists the
            clinical variables tested, each labelled with its Kruskal-Wallis p-value, e.g.
            <Text code>Grade (p=0.0012)</Text>. Switch it and the boxplot recomputes for that variable. (It defaults to
            the first variable.)</li>
          <li><Text strong>The boxplot</Text> — one box per clinical group:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Box</Text> — median (centre line), Q1–Q3 interquartile range (the box), whiskers
                (1.5 × IQR or data extent, whichever is smaller), and outliers plotted individually. Each group has its
                own colour (palette cycles per group).</li>
              <li><Text strong>Jittered scatter overlay</Text> — every raw patient value drawn as a small dot, offset
                sideways so overlapping values don't hide each other (deterministic jitter, ±18% of the box width).
                This is the "don't trust the summary alone" check: the box shows the shape, the dots show the real
                distribution, the sample size, and any peculiarities (bimodality, clusters, floor/ceiling effects).</li>
              <li><Text strong>X axis</Text> — the group labels, each with its sample count underneath
                (e.g. <Text code>G1 (n=14)</Text>). With ≤ 10 groups labels stay horizontal; with more they rotate 60°
                and a grey note above the chart reports the layout (height / label space).</li>
              <li><Text strong>Y axis</Text> — the omics value, labelled with the actual scale, e.g.
                <Text code>Expression log2(TPM+1)</Text> (the axis label is the authoritative per-dataset scale).</li>
              <li><Text strong>P-value line</Text> — centred above the plot:
                <Text code>Grade — Kruskal-Wallis p = 0.0012 (χ²=…)</Text>: the non-parametric test comparing all
                groups at once. This is the headline number of the tab.</li>
              <li><Text strong>Hover</Text> — a box shows its median / Q1 / Q3; a dot shows its raw value.</li>
            </ul>
          </li>
          <li><Text strong>Tumor vs Normal side panel</Text> — on the right, shown only when the dataset has normal
            samples and a <Text strong>continuous</Text> omics layer (expression / methylation / protein; CNA and MUT
            are categorical and never show it). It draws the same box + jitter for <Text code>Normal (n=…)</Text> vs
            <Text code>Tumor (n=…)</Text> with the <Text strong>Mann-Whitney p</Text> at the top
            (needs ≥ 3 samples per side). This answers "is this gene differentially expressed between tumour and
            normal tissue at all?" — a different question from the clinical-group test on the left.</li>
          <li><Text strong>Export</Text> — SVG / PNG buttons top-right of each chart
            (<Text code>analysis-group-diff</Text> for the main plot,
            <Text code>analysis-tumor-vs-normal</Text> for the side panel).</li>
        </ul>
        <img src="/clinomicscope/examples/analysis-group-diff.svg" alt="Boxplot tab — TCGA-KIRC 9-gene signature × grade" loading="lazy" style={{ width: '100%', maxWidth: 820, border: '1px solid #e2e6ed', borderRadius: 8, margin: '4px 0 4px' }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The Boxplot tab for the TCGA-KIRC 9-gene signature × grade: boxes = median / IQR / whiskers, dots = every patient value (jittered); the p-value above compares all groups (Kruskal-Wallis P = 0.0012 here).</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> The tab is empty when there is no categorical clinical variable with
          ≥ 2 groups (each ≥ 5 samples) to group by — the message reads "Group-level difference not available
          (single-gene omics × categorical clinical)". Groups smaller than 5 samples are dropped from the comparison.
        </Paragraph>
        <Title level={5} id="an-tab-profile" style={{ scrollMarginTop: 80 }}>Profile — signature trend</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text>
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Clinical variable dropdown</Text> — top-left; switch it and the profile recomputes.</li>
          <li><Text strong>The line chart</Text> — <Text strong>one line per gene</Text>, each point = that gene's mean
            z-score at one level of the clinical variable:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Y axis</Text> — <Text code>mean z-score</Text>: each gene was z-scored across all
                patients, so 0 = the cohort average and lines from different genes are comparable (a gene with huge raw
                expression and one with low expression both centre on 0).</li>
              <li><Text strong>X axis</Text> — the clinical variable's levels in <Text strong>natural order</Text>:
                numeric values first (1, 2, 3…; also "21-30", "T2", "Grade 3"), then Roman numerals
                (I &lt; II &lt; III, incl. "Stage II"), then Low &lt; High; anything else keeps its original order.
                The shape of each line across ordered levels is the point — a monotone rise or fall is a dose-response
                hint.</li>
              <li><Text strong>Error bars</Text> — each point carries ± SEM (shown on hover as
                <Text code>mean z = 0.32 ± 0.05 (n=229)</Text>). SEM is the uncertainty of the mean, <Text strong>not</Text>
                the spread of patients — a long bar means few patients, not a wide distribution.</li>
              <li><Text strong>Gaps</Text> — a gene with no valid values at a level (fewer than 3 patients) draws a
                break in its line, not a fake point.</li>
              <li><Text strong>Legend</Text> — scrollable, above the plot; one entry per gene (click to show/hide a
                gene's line). With many genes the legend scrolls instead of wrapping out of view.</li>
              <li><Text strong>Hover</Text> — <Text code>Grade · G3 — VEGFA: mean z = 0.26 ± 0.05 (n=206)</Text>.</li>
            </ul>
          </li>
          <li><Text strong>Reading it</Text> — genes whose lines track the signature's direction are its main drivers;
            a gene that runs flat while the others climb is independent of the phenotype; a line that crosses the
            others marks a context switch.</li>
          <li><Text strong>Export</Text> — SVG / PNG (<Text code>analysis-gene-profile</Text>).</li>
        </ul>
        <img src="/clinomicscope/examples/analysis-gene-profile.svg" alt="Profile tab — TCGA-KIRC 9-gene signature × grade" loading="lazy" style={{ width: '100%', maxWidth: 820, border: '1px solid #e2e6ed', borderRadius: 8, margin: '4px 0 4px' }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The Profile tab for the TCGA-KIRC 9-gene signature × grade: one line per gene, mean z-score ± SEM across the ordered grade levels (I &lt; II &lt; III…).</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> Profile needs <Text strong>≥ 2 genes</Text> and a clinical variable
          with ≥ 2 groups — otherwise the tab is empty ("Profile requires ≥2 genes and a clinical variable with ≥2
          groups"). Single-gene runs cannot use this tab.
        </Paragraph>
        <Title level={5} id="an-tab-heatmap" style={{ scrollMarginTop: 80 }}>Heatmap — pattern matrix</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text>
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Clinical variable dropdown</Text> — top-left; switch it and the matrix recomputes.</li>
          <li><Text strong>The heatmap</Text> — rows = genes, columns = clinical groups, each cell = the mean z-score
            of that gene in that group:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Colour scale</Text> — blue → white → orange (default ramp) from −1 to +1, i.e. a gene
                down-regulated in a group is blue, up-regulated is orange, at cohort average is white. Cells outside
                ±1 saturate (the axis is fixed at −1…+1 so all cells are directly comparable).</li>
              <li><Text strong>Rows</Text> — genes in the order you queried; <Text strong>columns</Text> — clinical
                groups in the backend's order (not re-clustered, unlike the Association tab's co-expression matrix —
                this one is deliberately readable, not clustered).</li>
              <li><Text strong>Draggable colour legend</Text> — the vertical colour bar on the right; drag its handles
                to filter which cells are shown (values outside the window turn grey). Dragging snaps to 0.1 steps so
                filtering is reproducible (e.g. show only |z| &gt; 0.5).</li>
              <li><Text strong>Hover</Text> — <Text code>VEGFA · G3 — mean z = 0.26</Text>; cells with no data (fewer
                than 3 patients in that group) show <Text code>n/a</Text>.</li>
            </ul>
          </li>
          <li><Text strong>Reading it</Text> — a <Text strong>row of consistent colour across groups</Text> = that
            gene is globally shifted; a <Text strong>block of genes with the same group pattern</Text> = coordinated
            regulation (shared pathway / programme); a gene that flips direction between adjacent groups is worth a
            second look.</li>
          <li><Text strong>Export</Text> — SVG / PNG (<Text code>analysis-heatmap</Text>).</li>
        </ul>
        <img src="/clinomicscope/examples/analysis-heatmap.svg" alt="Heatmap tab — TCGA-KIRC 9-gene signature × grade" loading="lazy" style={{ width: '100%', maxWidth: 820, border: '1px solid #e2e6ed', borderRadius: 8, margin: '4px 0 4px' }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The Heatmap tab for the TCGA-KIRC 9-gene signature × grade: mean z-score per gene per group (blue = down, white = average, orange = up); drag the right-hand legend handles to filter cells (snaps to 0.1 steps).</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> Needs <Text strong>≥ 2 genes</Text> and a categorical clinical
          feature ("Heatmap requires ≥2 genes and a categorical clinical feature"). A gene × group cell needs ≥ 3
          patients to be computed, otherwise it is n/a.
                </Paragraph>
                </>
              ),
            },
          ]}
        />
      </div>

      {/* Group 2 — Survival & prognosis */}
      <div id="an-res-survival" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-res-survival') ? ['an-res-survival'] : []}
          onChange={(keys) => toggleGroup('an-res-survival', keys)}
          items={[
            {
              key: 'an-res-survival',
              label: groupLabel('an-res-survival', 'Results · Survival & Prognosis'),
              children: (
                <>
                  <Paragraph style={{ fontSize: 13 }}>
                    Do the associations translate into prognosis? Kaplan-Meier + univariate Cox (<a href="#an-tab-survival" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-survival'); }}>Survival</a>)
                    and confounder-adjusted multivariate Cox (<a href="#an-tab-forest" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-forest'); }}>Forest</a>).
                  </Paragraph>
                  <div style={{ marginBottom: 8 }}>
                    <TabChip id="an-tab-survival" label="Survival" />
                    <TabChip id="an-tab-forest" label="Forest" />
                  </div>
                  <Title level={5} id="an-tab-survival" style={{ scrollMarginTop: 80 }}>Survival — Kaplan-Meier &amp; Cox</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text> Every survival endpoint the dataset provides
          (OS / DSS / PFI) is analysed <Text strong>automatically</Text>, so the tab shows one panel per gene ×
          endpoint, arranged two per row:
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Panel title</Text> — <Text code>{'{gene} · OS'}</Text> (endpoint short name).</li>
          <li><Text strong>The Kaplan-Meier plot</Text>:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Two step curves</Text> — <Text strong>High</Text> (orange) vs <Text strong>Low</Text>
                (blue) omics group, stepped at every event time. A drop is one or more events; the group whose curve
                stays higher survives longer.</li>
              <li><Text strong>95% CI bands</Text> — the translucent bands around each curve (Greenwood confidence
                intervals): wider = fewer patients still at risk. The bands collapsing at the right edge is normal —
                that's where the cohort runs out.</li>
              <li><Text strong>Censor ticks</Text> — the small vertical marks on the curves: patients whose follow-up
                ended without the event (still alive / lost / study end). They tell you the curve's right side is
                supported by fewer patients, which is exactly why the CI widens there.</li>
              <li><Text strong>X axis</Text> — Months, auto-scaled to the follow-up range with ~6 round ticks.
                <Text strong>Y axis</Text> — the endpoint name, 0 → 1 (survival probability).</li>
              <li><Text strong>No. at risk table</Text> — below the plot: how many patients of each group were still
                event-free at each x tick (High / Low rows). This is the honest sample-size readout — a "significant"
                curve with 3 patients left at year 3 is not what it looks like.</li>
            </ul>
          </li>
          <li><Text strong>The stats box</Text> — top-left inside the plot, four lines:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>● High / ● Low</Text> — the group legend with their colours.</li>
              <li><Text strong>Log-rank P = …</Text> — the test comparing the two curves as a whole (quoted as
                e.g. 0.0143; values &lt; 0.0001 shown in scientific notation).</li>
              <li><Text strong>HR = … (95% CI …)</Text> — the Cox hazard ratio with its confidence interval. HR &gt; 1
                = the High group reaches the endpoint sooner (worse OS), HR &lt; 1 = protective. The CI tells you the
                precision; if it crosses 1 the effect is not significant at 5%.</li>
              <li><Text strong>Cut-off description</Text> — exactly how the groups were split, e.g.
                <Text code>High: ≥ median (n=300) / Low: &lt; median (n=231)</Text>. Always read this before quoting
                an HR — "high vs low" means the median split unless stated otherwise.</li>
            </ul>
          </li>
          <li><Text strong>Export</Text> — every panel exports independently (SVG / PNG,
            <Text code>analysis-km-{'{gene}-{endpoint}'}</Text>).</li>
        </ul>
        <img src="/clinomicscope/examples/analysis-km-multi-gene-z-score-OS.svg" alt="Survival tab — TCGA-KIRC 9-gene signature × OS" loading="lazy" style={{ width: '100%', maxWidth: 420, display: 'block', margin: '4px auto', border: '1px solid #e2e6ed', borderRadius: 8 }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>One Survival panel (TCGA-KIRC, 9-gene signature × OS): KM curves with 95% CI bands, censor ticks, the No. at risk table below, and the stats box (Log-rank P, Cox HR with CI, cut-off description).</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> No panels appear when the dataset has no survival data or fewer than
          10 patients per group ("Survival analysis not available…"). An endpoint with too few events is skipped
          automatically. Survival is the only tab that needs no explicit clinical selection — endpoints are tested
          automatically.
        </Paragraph>
        <Title level={5} id="an-tab-forest" style={{ scrollMarginTop: 80 }}>Forest — independent prognostic factors</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text>
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Endpoint dropdown</Text> — top-left; switch between OS / DSS / PFI (whichever the dataset
            provides). Both panels below update for the chosen endpoint.</li>
          <li><Text strong>Univariate forest plot</Text> — one row per tested variable, first row on top:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Row label</Text> — the variable and its two compared groups, e.g.
                <Text code>Grade: G4 vs rest</Text>, <Text code>Stage: Stage IV vs rest</Text>, or
                <Text code>VEGFA (Expr) High vs Low</Text> for the gene rows. Multi-level variables appear as one row
                per level, each compared against all the rest; binary variables use the largest category as reference.</li>
              <li><Text strong>Point</Text> — the hazard ratio (log scale); <Text strong>whiskers</Text> — the 95% CI.
                Orange = significant (P &lt; 0.05), blue = not.</li>
              <li><Text strong>Dashed vertical line at HR = 1</Text> — the null: a whisker crossing it is not
                significant at 5%. HR &lt; 1 = protective, HR &gt; 1 = risk.</li>
              <li><Text strong>X axis</Text> — <Text code>Hazard ratio (log scale)</Text>, 0.03 → 30 (log ticks).</li>
              <li><Text strong>Hover</Text> — <Text code>label · HR = 3.592 [2.618, 4.927] · P = 1.2e-08 · n = 78 vs
                453</Text> — the exact effect, CI, P and the two group sizes.</li>
            </ul>
          </li>
          <li><Text strong>Multivariate Cox (adjusted) panel</Text> — below the divider, <Text strong>one mini forest
            per gene × endpoint</Text>, only when you selected clinical covariates in Step 3:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Model line</Text> — e.g. <Text code>VEGFA · n = 525 · adjusted for Grade (G2 vs rest),
                Stage (Stage I vs rest)</Text>: the gene's High/Low group plus the selected covariates, fitted in one
                Cox model (pure Python lifelines, no R).</li>
              <li><Text strong>Rows</Text> — the gene row (<Text code>VEGFA (Expr)</Text>) plus one row per covariate;
                each row's HR is adjusted for everything else in the model. A gene that was significant univariately
                but whose adjusted HR loses significance is <Text strong>explained by the covariates</Text> (confounded
                / not independent); one that stays significant is an <Text strong>independent prognostic factor</Text>.
                Continuous covariates are median-split, multi-level ones use largest-group vs rest.</li>
              <li>Same encoding as the univariate plot (log scale, HR = 1 reference line, orange = P &lt; 0.05).</li>
            </ul>
          </li>
          <li><Text strong>Export</Text> — SVG / PNG for the univariate plot (<Text code>analysis-forest</Text>) and
            for every multivariate mini-forest (<Text code>analysis-multivar-cox-{'{endpoint}-{gene}'}</Text>).</li>
        </ul>
        <img src="/clinomicscope/examples/analysis-forest.svg" alt="Forest tab — TCGA-KIRC OS univariate Cox" loading="lazy" style={{ width: '100%', maxWidth: 820, border: '1px solid #e2e6ed', borderRadius: 8, margin: '4px 0 4px' }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The Forest tab, TCGA-KIRC OS: univariate hazard ratios on a log scale with 95% CI whiskers and the dashed HR = 1 reference line; the Multivariate Cox (adjusted) panel below fits each gene together with your selected covariates.</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> No forest at all when the dataset has no survival endpoint or no
          usable variable. The multivariate panel is omitted with a grey explanation when you selected no clinical
          covariates ("Multivariate Cox (adjusted) is not shown — it needs at least one usable clinical covariate…").
          Rows with non-finite HR / CI are skipped from the plot.
                </Paragraph>
                </>
              ),
            },
          ]}
        />
      </div>

      {/* Group 3 — Mechanisms & interactions */}
      <div id="an-res-mech" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-res-mech') ? ['an-res-mech'] : []}
          onChange={(keys) => toggleGroup('an-res-mech', keys)}
          items={[
            {
              key: 'an-res-mech',
              label: groupLabel('an-res-mech', 'Results · Mechanisms & Interactions'),
              children: (
                <>
                  <Paragraph style={{ fontSize: 13 }}>
                    How do the hit genes relate to each other and to known biology — prior interaction networks
                    (<a href="#an-tab-network" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-network'); }}>Network</a>),
                    pairwise association and mutation co-occurrence matrices
                    (<a href="#an-tab-association" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-association'); }}>Association</a>),
                    and single-gene discrimination
                    (<a href="#an-tab-roc" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-roc'); }}>ROC</a>).
                  </Paragraph>
                  <div style={{ marginBottom: 8 }}>
                    <TabChip id="an-tab-network" label="Network" />
                    <TabChip id="an-tab-association" label="Association" />
                    <TabChip id="an-tab-roc" label="ROC" />
                  </div>
                  <Title level={5} id="an-tab-network" style={{ scrollMarginTop: 80 }}>Network — from hits to mechanisms</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text>
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Header bar</Text> — dataset · node/edge counts (e.g. <Text code>500 of 2,661 nodes · 1,404
            of 4,617 edges</Text>; "of …" means the full graph was capped at 500 nodes — hover the ? <UiHelpTip /> for
            the export advice), and three export buttons: <UiBtn>PNG</UiBtn> <UiBtn>SVG</UiBtn> (both render the
            current view) and <UiBtn>JSON</UiBtn> (re-fetches the <Text strong>full</Text> network, uncapped, as
            graph JSON — for your own tools).</li>
          <li><Text strong>Clin-enriched edges</Text> — the dropdown under the header:
            <UiSelect value="grade (FDR 3.2e-2)" width={150} />: pick one significant clinical variable from your
            Bubble results (labelled with its FDR). This adds <Text strong>teal dashed edges</Text> for gene pairs
            whose co-expression <Text strong>differs between the clinical groups</Text> (differential co-expression,
            |dcorr| ≥ the threshold in the number box, default 0.15, adjustable 0–1). A pair connected only in one
            group (e.g. co-expressed in MSI-H but not MSS) is exactly the kind of context-dependent regulation this
            layer surfaces.</li>
          <li><Text strong>The network canvas</Text> — cytoscape rendering:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Node shape</Text> = molecular identity (TF / ligand / receptor / enzyme / kinase / …);
                <Text strong>node colour</Text> = annotation class (oncogene / tumour suppressor / drug target / immune
                …); node size ∝ degree (hub genes are bigger); your seed genes keep a thin black outline.</li>
              <li><Text strong>Edge style</Text> — solid = STRING PPI / co-expression, dashed = ceRNA, arrow = directed
                regulation (activation / inhibition) from OmniPath or TF-target sources. The legend below the canvas
                lists every edge type with its colour.</li>
              <li><Text strong>Drag</Text> nodes to rearrange; <Text strong>click a node</Text> to open the
                <Text strong>NodeDetail panel</Text> with 15+ annotation fields (OncoKB role, pathways, GO terms,
                expression stats, drug-target status…).</li>
              <li><Text strong>Layout</Text> — two buttons, <UiBtn>fcose</UiBtn> (force-directed, clusters
                related genes together — the default) and <UiBtn>grid</UiBtn> (uniform grid, useful for dense
                graphs).</li>
            </ul>
          </li>
          <li><Text strong>Advanced filters</Text> — the collapsible panel (each control has a ? <UiHelpTip />
            explaining its method): STRING confidence <UiSelect value="≥ 400" width={74} />, network depth
            <UiSelect value="1" width={48} />, Compute ceRNA <UiSwitch />, K-core <UiSelect value="off" width={58} />,
            seed-connected <UiSwitch /> / pathway-coloc <UiSwitch /> / TF-coexp <UiSwitch /> / corr-p <UiSwitch />
            toggles, GTEx-tissue filter <UiSwitch /> with its expression threshold (default 1.0), STRING evidence
            channels (experiments / database / textmining / coexpression…) and OmniPath quality filters
            (consensus / curated ≥ 2× / ≥ 2 sources). Change anything and click
            <UiBtn primary>Re-run</UiBtn>; the "Default filtering applied" line below the header lists what the
            current network actually used.</li>
          <li><Text strong>Loading / empty</Text> — "Building interaction network…" while computing; the canvas area
            shows "Click Re-run to build the interaction network" if nothing has been generated yet.</li>
        </ul>
        <img src="/clinomicscope/examples/analysis-network-TCGA-KIRC.svg" alt="Network tab — TCGA-KIRC 9-gene signature" loading="lazy" style={{ width: '100%', maxWidth: 820, border: '1px solid #e2e6ed', borderRadius: 8, margin: '4px 0 4px' }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The Network tab, TCGA-KIRC 9-gene signature: 500 of 2,661 nodes · 1,404 of 4,617 edges — node shape = molecular type, colour = annotation class, size = degree; export JSON for the full graph.</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Reading it.</Text> Edges are a blend of prior knowledge (STRING / OmniPath / curated
          regulation) and <Text strong>your dataset's own co-expression</Text> — so an edge means "supported by the
          literature and/or correlated in this cohort", not "proven to bind". Use the network to (a) see how your hit
          genes connect to each other and to known regulators, (b) find hub partners worth testing, and (c) with the
          clin-enriched layer, spot regulation that only appears in one clinical group.
        </Paragraph>
        <Title level={5} id="an-network-sources" style={{ scrollMarginTop: 80 }}>Data sources &amp; computation</Title>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Prior-knowledge layers</Text> — merged into one backbone by the STRING network query:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>STRING</Text> — PPI links plus <Text strong>actions</Text> (directed activation /
                inhibition); confidence threshold ≥ 400 by default (600 / 700 / 800 / 1000 selectable) and evidence
                channels (experiments / database / textmining / coexpression) filterable.</li>
              <li><Text strong>OmniPath</Text> — directed, signed interactions with quality filters (multi-database
                consensus / curated ≥ 2× / ≥ 2 sources).</li>
              <li><Text strong>Curated regulation</Text> — TF → target, ligand–receptor, cellphone and cellchat
                interaction tables.</li>
              <li><Text strong>ceRNA (opt-in)</Text> — inferred lncRNA-sponge → mRNA layer: two transcripts sharing
                enough targeting miRNAs act as competing endogenous RNAs. miRNA→target evidence comes from 13 sources
                — nine prediction tools (RNA22 v2.0, miRcode v11, TargetScan v7.2, PITA v6, PicTar 2007, miRDB v6.0,
                mirTarBase v2019, miRanda v3.3a, RNAhybrid v2.1.2) plus four lncRNA–miRNA databases (LncBase v2,
                LncRNA2Target v3.0, LncTarD v2019, LncACTdb v2.0) — with a weighted consensus (prediction +1, curated
                +2) and a <Text code>dbnum ≥ 2</Text> cut-off; pairs are kept if supported by ≥ 1 tool (P &lt; 0.05 where
                applicable) or directly by low-throughput experiments, following Chen X, Liu Q, Wu J, Zhou P, Zhao M &amp;
                Song J, “DSS1 inhibits autophagy to activate epithelial–mesenchymal transition in a pro-metastatic niche
                of renal cell carcinoma”, <Text code>Nat. Commun.</Text> 16, 6769 (2025),{' '}
                <a href="https://www.nature.com/articles/s41467-025-62135-9" target="_blank" rel="noreferrer"
                  style={{ color: '#1a5276', textDecoration: 'underline', textUnderlineOffset: 3 }}>
                  https://www.nature.com/articles/s41467-025-62135-9
                </a>. ceRNA edges are scored with a hypergeometric test on shared miRNAs (P &lt; 0.05), requiring ≥ 2
                shared miRNAs.</li>
            </ul>
          </li>
          <li><Text strong>Your dataset's own co-expression</Text> — Spearman correlation between the seed genes in
            the selected omics layer; every seed–seed edge carries a blended weight
            <Text code> alpha × STRING_norm + (1 − alpha) × |corr|</Text> (alpha = 0.5 default, adjustable).</li>
          <li><Text strong>Clin-enriched layer (dcoexp)</Text> — for the chosen significant clinical variable, each
            pair gets a teal dashed edge weighted by the <Text strong>differential co-expression</Text> between the
            clinical target group and the rest (dcorr = corr_target − corr_rest), shown when |dcorr| ≥ the threshold
            (default 0.15).</li>
          <li><Text strong>Node annotations</Text> — gene_anno.sqlite: molecular type (TF / ligand / receptor /
            kinase …), cancer role, immune gene, OncoKB actionability, drug target (Pharos), pathways, GO terms,
            HPA subcellular location, cell markers.</li>
          <li><Text strong>Expansion &amp; pruning</Text> — network depth (shells of expansion, default 1),
            k-core trimming (your genes always kept), seed-connected / shared-pathway / TF-coexpression constraints,
            GTEx tissue baseline-expression filter; rendered with the <Text strong>fcose</Text> force-directed layout
            (node repulsion 9000, ideal edge length 70).</li>
          <li><Text strong>Scale</Text> — the view caps at 500 nodes; export JSON to fetch the full uncapped graph.</li>
        </ul>
        <Title level={5} id="an-tab-association" style={{ scrollMarginTop: 80 }}>Association — pairwise matrices</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text> Three stacked sections, each with its own title
          and export buttons:
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Clinical variable associations</Text> — the upper matrix
            (<Text code>analysis-clin-associations</Text>): one cell per pair of clinical variables, the statistic
            chosen by the pair's types — Cramér's V (categorical × categorical), Spearman ρ (continuous ×
            continuous), η² (categorical × continuous, one-way ANOVA P). Significance is marked with stars; colour
            intensity = the association strength; the draggable colour legend filters the visible range and the
            matrix can be zoomed/panned with the dataZoom sliders. This is where you find <Text strong>redundant
            clinical variables</Text> (e.g. stage and pT strongly correlated) — useful before putting covariates into
            the Forest tab's multivariate models.</li>
          <li><Text strong>Gene co-expression (Spearman, hierarchical clustering)</Text> — the middle matrix
            (<Text code>analysis-gene-coexpression</Text>): pairwise Spearman ρ between your queried genes
            (needs ≥ 10 shared patients per pair), with rows/columns reordered by average-linkage hierarchical
            clustering on 1−|ρ| — so strongly correlated genes <Text strong>cluster together</Text> into visual
            blocks (unlike the Heatmap tab, which is deliberately un-clustered). Same draggable legend / dataZoom.</li>
          <li><Text strong>Mutation co-occurrence / mutual exclusivity</Text> — shown only when the omics layer is
            <Text strong>Mutation</Text> and you queried ≥ 2 genes:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Heat-map</Text> (<Text code>analysis-mut-cooccurrence</Text>): every gene pair tested on
                a patient-level 2×2 table (both / A only / B only / neither mutated) with Fisher exact + BH-FDR across
                pairs. <Text strong>Red</Text> = mutually exclusive (OR &lt; 1), <Text strong>blue</Text> = co-occurring
                (OR &gt; 1), intensity = −log10 FDR.</li>
              <li><Text strong>Sortable table</Text> — the pairs with OR / P / FDR and the four 2×2 counts. Mutually
                exclusive pairs are classic candidates for <Text strong>functional redundancy</Text> or synthetic
                lethality (one hit per pathway is enough); co-occurring pairs suggest cooperative drivers.</li>
            </ul>
          </li>
        </ul>
        <img src="/clinomicscope/examples/analysis-clin-associations.svg" alt="Association tab — TCGA-KIRC clinical matrix" loading="lazy" style={{ width: '100%', maxWidth: 820, border: '1px solid #e2e6ed', borderRadius: 8, margin: '4px 0 4px' }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The Association tab, TCGA-KIRC: clinical-variable association matrix (Cramér's V / Spearman ρ / η² with significance stars) — strong blocks reveal redundant variables; the co-expression and mutation panels sit below.</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> The clinical matrix needs ≥ 2 clinical variables, the co-expression
          matrix ≥ 2 genes (each with enough shared samples) — otherwise the section is simply absent. On the Mutation
          layer with &lt; 2 genes the co-occurrence section shows "Requires ≥ 2 genes…"; with no testable pairs it
          explains that none of the genes were mutated or every pair had too few events.
        </Paragraph>
        <Title level={5} id="an-tab-roc" style={{ scrollMarginTop: 80 }}>ROC — discrimination power</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text>
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>The square ROC plot</Text> — one curve per binary comparison:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>X axis</Text> — false positive rate (1 − specificity); <Text strong>Y axis</Text> — true
                positive rate (sensitivity). A curve hugging the top-left corner is a strong discriminator.</li>
              <li><Text strong>Dashed diagonal</Text> — chance (AUC = 0.5). Curves are oriented to lie at or above it
                (AUC ≥ 0.5; the group order in the legend reflects the positive direction).</li>
              <li><Text strong>One curve per comparison</Text> — tumor vs normal (if the dataset has normals) plus
                every <Text strong>exactly two-group</Text> clinical variable, each evaluated for your gene(s) (single
                gene value or the multi-gene average z-score).</li>
              <li><Text strong>Hover</Text> — <Text code>curve name · FPR = 0.200 · TPR = 0.850</Text> at the cursor
                point.</li>
            </ul>
          </li>
          <li><Text strong>Legend (right side, clickable)</Text> — first row <Text code>Chance (AUC=0.5)</Text>, then
            one row per curve: <Text code>Stage: Stage IV vs rest (AUC=0.581, n=530)</Text> with its colour.
            <Text strong>Click a row to show / hide that curve</Text> (useful when many curves overlap).</li>
          <li><Text strong>Skipped line</Text> — below the title: variables that produced no curve because they are
            not binary (e.g. <Text code>Skipped (not binary / no two-group data): age, stage …</Text>). If your
            variable of interest is there, ROC simply cannot score it — that's expected, not a bug.</li>
          <li><Text strong>Reading it</Text> — AUC ≈ 1 = perfect separation, 0.9+ = excellent, 0.7–0.8 = usable
            marker, ~0.5 = no discriminative information. Discrimination is <Text strong>not</Text> causation: a gene
            that separates stage IV from stage I may simply be downstream of stage. Read ROC together with Survival /
            Forest (prognosis) and Bubble (association) before claiming biomarker value.</li>
          <li><Text strong>Export</Text> — SVG / PNG (<Text code>analysis-roc</Text>).</li>
        </ul>
        <img src="/clinomicscope/examples/analysis-roc.svg" alt="ROC tab — TCGA-KIRC discrimination curves" loading="lazy" style={{ width: '100%', maxWidth: 420, display: 'block', margin: '4px auto', border: '1px solid #e2e6ed', borderRadius: 8 }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The ROC tab, TCGA-KIRC: one curve per binary comparison with its AUC and n; the dashed diagonal is chance (AUC 0.5); click a legend entry to show / hide a curve.</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> Empty when the omics layer is not continuous or there is no binary
          comparison at all ("ROC not available — requires a continuous omics layer and at least one binary comparison
          (tumor vs normal or a two-group clinical variable)").
                </Paragraph>
                </>
              ),
            },
          ]}
        />
      </div>

      {/* Group 4 — Pathway enrichment */}
      <div id="an-res-pathway" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-res-pathway') ? ['an-res-pathway'] : []}
          onChange={(keys) => toggleGroup('an-res-pathway', keys)}
          items={[
            {
              key: 'an-res-pathway',
              label: groupLabel('an-res-pathway', 'Results · Pathway Enrichment'),
              children: (
                <>
                  <Paragraph style={{ fontSize: 13 }}>
                    From single genes to pathways: whole-transcriptome enrichment
                    (<a href="#an-tab-gsea" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-gsea'); }}>GSEA</a>) and
                    KEGG pathway maps coloured with your data
                    (<a href="#an-tab-pathview" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-pathview'); }}>Pathview</a>).
                  </Paragraph>
                  <div style={{ marginBottom: 8 }}>
                    <TabChip id="an-tab-gsea" label="GSEA" />
                    <TabChip id="an-tab-pathview" label="Pathview" />
                  </div>
                  <Title level={5} id="an-tab-gsea" style={{ scrollMarginTop: 80 }}>GSEA — pathway-level landscape</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>What it answers.</Text> Which biological pathways are globally shifted between two clinical
          groups — without needing any single gene to pass a significance threshold. Instead of "is my gene in an
          enriched pathway", it asks "is the whole pathway's gene list pushed up or down in this group's transcriptome?".
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>When to use it.</Text> After Bubble / Survival have identified a clinically interesting contrast
          (e.g. high-grade vs low-grade, responder vs non-responder, mutated vs wild-type). GSEA turns the gene-level
          story into a pathway-level hypothesis you can test experimentally. It is usually more sensitive than single-gene
          enrichment (ORA) because it uses the full ranking rather than a hit list.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>How it works.</Text> Every gene is ranked by its omics difference between group A and group B
          (Welch t statistic on the expression values). For each KEGG pathway, a running enrichment score walks down the
          ranking and accumulates when a pathway gene is met — the <Text strong>NES</Text> (normalised enrichment score)
          is the peak deviation, sign-corrected for pathway size. Significance comes from
          <Text strong>500 permutations</Text> of the pathway labels (nominal P and FDR). Computation is
          <Text strong>progressive</Text>: the plot appears after the first 10 permutations and refines through 50 → 100
          → 500 (only candidate pathways are permuted deeply), so you see results in seconds instead of minutes.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Method details.</Text> This is the <Text strong>prerank</Text> variant of GSEA (Subramanian et
          al. 2005): genes are first ranked by a metric — here the Welch t statistic per gene between the two groups
          (each group ≥ 5 patients) — and the enrichment score walks that <Text strong>fixed</Text> ranking. Only KEGG
          gene sets of <Text strong>5–500 genes</Text> are tested; hits contribute |t| (power 1), misses −1/(n − n_hit),
          and the ES is the max |running sum|. The null is built by <Text strong>gene-set permutations</Text>
          (reshuffling set membership against the fixed ranking, not sample labels); significance is two-tailed,
          p = (1 + #(|null ES| ≥ |ES|)) / (n_perm + 1), NES = ES / mean(|null ES|), and FDR is Benjamini-Hochberg on
          the permutation p-values. Deep permutations are spent only on surviving candidates (checkpoints 10 → 50 →
          100 → 500; from 100 permutations on, only sets with nominal P &lt; 0.25 are carried, from 500 on only
          P &lt; 0.10) — this is why the plot appears in seconds and refines progressively. To reproduce the analysis
          yourself, run the same prerank GSEA in the GSEA desktop software or the <Text code>fgsea</Text> R package
          with the KEGG gene sets and your own group labels.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>What data it needs.</Text> A continuous omics layer (Expression by default; any layer that can be
          ranked) and a binary clinical contrast. The contrast picker lists every biology-meaningful split the dataset
          supports (e.g. ER pos vs neg, grade g4 vs not g4, stage IV vs not IV), each with its group sizes — choose one,
          or let the first contrast load by default.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text> Entering the GSEA tab, top to bottom:
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Contrast dropdown</Text> — the Select at the top-left of the chart area
            <UiSelect value="grade — g4 vs not g4 (n=76 vs 454)" width={230} />, pre-filled with the
            first available contrast. Every option is one biology-meaningful comparison, labelled with its two groups
            and sample sizes, e.g. <Text code>grade — g4 vs not g4 (n=76 vs 454)</Text> or
            <Text code>ER status — pos vs neg (n=500 vs 120)</Text>. The first group (A) is the "positive" class and
            defines the sign of NES: positive NES always means "enriched in group A". Switch the contrast and the
            whole computation restarts for it.</li>
          <li><Text strong>Progressive status line</Text> — under the dropdown while a contrast computes:
            <Text code>Running GSEA permutations (10 / 500)…</Text>, then
            <Text code>Preliminary GSEA shown — refining with more permutations (100 / 500)…</Text>. The plot is
            already visible and clickable at 10 permutations; it refines in the background (50 → 100 → 500) and only
            deeply permutes the candidate pathways, so most contrasts finish in seconds. When the line disappears the
            result is final.</li>
          <li><Text strong>NES bar plot</Text> — the main chart. The y-axis lists the pathway names (wrapped, never
            truncated); the x-axis is the <Text strong>NES</Text> value. Bars are drawn in two blocks: the 15 most
            positive (group-A-enriched, orange) at the top and the 15 most negative (group-B-enriched, blue) at the
            bottom — so you always see both directions even if one dominates. Bar length = NES; bar colour = orange if
            the pathway is significant (nominal P &lt; 0.05) and positive, blue if significant and negative, grey if not
            significant (keep an eye on grey bars — a big |NES| can still be non-significant with few genes). The
            <Text code>P = …</Text> label at each bar's extending end is the nominal permutation P. Hover a bar for the
            full card: pathway name, KEGG id, NES, P, FDR, gene-set size, and the <Text strong>leading-edge genes</Text>
            (the ones driving the enrichment, capped at 20).</li>
          <li><Text strong>Running-sum panel</Text> — below the bars, shown for the pathway you click (the caption
            says "click any bar to switch"). It is three stacked charts sharing one 0→1 rank axis (every gene in the
            dataset, ranked by its Welch-t statistic from group A to group B):
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Top — the ES curve</Text> (green): the running enrichment score walks down the ranking
                and jumps up when a pathway gene is met, down otherwise; the <Text strong>peak pin</Text> marks the max
                |ES| and the point where the leading edge ends. A curve that climbs early and stays high means the
                pathway's genes are concentrated at the top of the ranking (strong enrichment).</li>
              <li><Text strong>Middle — the hit barcode</Text>: one red tick per pathway gene at its position in the
                ranking. Ticks clustered near the left edge = the pathway's genes are all early in the ranking; spread
                ticks = weak enrichment.</li>
              <li><Text strong>Bottom — the rank metric</Text>: the Welch-t statistic of every gene (orange = up in
                group A, blue = up in group B). The x-positions of the barcode ticks above should align with the tall
                orange bars — that alignment is what the ES curve is measuring. (The axis is clipped at ±30 because
                near-constant low-expressed genes can produce extreme t values; clipping is display-only, the ranking
                itself is untouched.)</li>
            </ul>
            The panel title states the pathway and its stats: <Text code>NES = 2.04 · P = 0.002 · FDR = 0.047</Text>.
          </li>
          <li><Text strong>Gene-set table</Text> — below the charts, one row per pathway, pre-sorted by FDR (most
            significant first), paginated at 10 with a total counter:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Gene set</Text> — pathway name with its KEGG id underneath (e.g.
                <Text code>hsa04060</Text>).</li>
              <li><Text strong>DB</Text> — the database tag (KEGG, and others when available).</li>
              <li><Text strong>NES</Text> — the normalised enrichment score (sign = direction, magnitude = strength).</li>
              <li><Text strong>norm P</Text> — the nominal permutation p-value (red when &lt; 0.05).</li>
              <li><Text strong>FDR</Text> — the multiple-testing-adjusted value across all tested gene sets (red when
                &lt; 0.05). The number to quote.</li>
              <li><Text strong>Size</Text> — how many genes of the pathway were measurable in this dataset.</li>
              <li><Text strong>Leading edge</Text> — the genes that actually drive the enrichment (first 8 shown with
                an ellipsis); these are your candidate genes for validation.</li>
            </ul>
            Every column is sortable.</li>
          <li><Text strong>Export</Text> — the NES bar plot and the running-sum panel each have SVG / PNG buttons in
            their top-right corner (files: <Text code>analysis-gsea.svg</Text>,
            <Text code>analysis-gsea-running-&lt;pathway-id&gt;.svg</Text>):</li>
        </ul>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '12px 20px', margin: '6px 0 10px', padding: '10px 12px', border: '1px dashed #c9d4e2', borderRadius: 8, background: '#f7fafd' }}>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>Chart card banner — click a bar to open the running-sum panel</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiBtn>SVG</UiBtn>
              <UiBtn>PNG</UiBtn>
              <span style={{ fontSize: 11.5, color: '#8c8fa3' }}>top-right corner of each panel</span>
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>Gene-set table — one line per pathway</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiTag color="#1a5276">Valine, leucine and isoleucine degradation</UiTag>
              <span style={{ fontSize: 11, color: '#8c8fa3' }}>kegg:hsa00280</span>
              <UiTag color="#c0392b">NES +3.13</UiTag>
              <UiTag color="#c0392b">FDR 0.009</UiTag>
            </div>
          </div>
        </div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> GSEA needs a continuous ranking, so on categorical omics layers
          (CNA / MUT) the tab shows an explanation instead. If no contrast exists for the current dataset / variable
          (e.g. everything is continuous and un-splittable), you see "GSEA cannot run for this dataset / clinical
          variable." Building the contrast list is the slowest step (20–30&nbsp;s on large datasets — the request
          timeout accounts for it, and the tab says so while it waits); the permutation run itself streams a progress
          bar. If the server genuinely does not respond, you see "The GSEA server did not respond — please retry."
        </Paragraph>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 16px', margin: '8px 0 4px' }}>
          <figure style={{ flex: '1 1 46%', maxWidth: 520, margin: 0 }}>
            <img src="/clinomicscope/docs/analysis-gsea.svg" alt="GSEA NES bar plot of the TCGA-KIRC grade g4 vs not g4 contrast" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>The NES bar plot</b> — one bar per pathway, sorted by NES; orange = enriched in one group, blue = in the other (legend top-left). Click a bar to open that pathway's running-sum panel below.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', maxWidth: 520, margin: 0 }}>
            <img src="/clinomicscope/docs/analysis-gsea-running-kegg-hsa00280.svg" alt="GSEA running ES sum panel — kegg:hsa00280 Valine degradation" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>The running-sum (ES) panel</b> of the top-enriched pathway for the worked example below (kegg:hsa00280 · Valine, leucine and isoleucine degradation, NES = +3.13, P = 0.002, FDR = 0.009): the green ES curve with its <b>peak pin</b> (ES = 0.75), the <b>hit barcodes</b> and the <b>rank metric</b> underneath, all sharing one gene-rank x-axis.</figcaption>
          </figure>
        </div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Reading the results — worked example.</Text> Running <Text code>TCGA-KIRC</Text> (Expression,
          KEGG) with contrast <Text strong>grade g4 vs not g4</Text> (n=76 vs 454, 500 permutations) enriches, at the
          top of the positive side, <Text strong>Viral protein interaction with cytokine and cytokine receptor</Text>
          (NES = <Text strong>+2.04</Text>, P = 0.002, FDR = 0.047) together with <Text strong>Cytokine-cytokine
          receptor interaction</Text> (+1.62), <Text strong>Primary immunodeficiency</Text> (+2.01) and
          <Text strong>Complement and coagulation cascades</Text> (+1.71); the negative side is topped by
          <Text strong>Fatty acid degradation</Text> (NES = <Text strong>-2.01</Text>) and Histidine metabolism
          (-1.98). Read: grade-4 ccRCC is transcriptionally shifted towards an immune-cytokine / inflammation programme
          with down-regulated metabolic pathways — a plausible, testable story for tumour aggressiveness. Positive NES
          always means "enriched in group A" (the first level in the contrast label), negative = group B.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>In your own research.</Text> Use GSEA to (a) characterise the biology of a group you care about,
          (b) generate a shortlist of pathways for validation (check the leading-edge genes — they are the ones to knock
          down / overexpress), and (c) compare contrasts with each other (e.g. which pathways flip between stage III and
          IV?). In a paper, report NES, FDR and the contrast definition, and note the permutation count. Export the bar
          plot or running-sum curve via the SVG / PNG buttons.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Limits.</Text> NES is a ranking-based summary — a pathway enriched in only a handful of strongly
          shifted genes can score high; check the leading edge and the running-sum curve before trusting it. FDR is
          estimated from 500 permutations (values near 0.05 should be treated as suggestive). GSEA needs a continuous
          ranking, so categorical layers (CNA / MUT) cannot be ranked this way and are excluded.
        </Paragraph>
        <Title level={5} id="an-tab-pathview" style={{ scrollMarginTop: 80 }}>Pathview: KEGG pathway maps</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text> Pathways containing ≥ 5 of your analysed genes
          are ranked by significance (smallest gene FDR) and the <Text strong>top 3</Text> are drawn, one section per
          pathway, scrollable:
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Section header</Text> — <Text code>1. Pathways in cancer</Text>, the official KEGG page link
            (kegg.jp), a red tag <Text code>N hit gene(s)</Text>, the hit gene list, and the
            <Text code>min FDR = …</Text> (significance) when available.</li>
          <li><Text strong>The KEGG map itself</Text> (server-rendered SVG, overlaid on the canonical pathway image):
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Gene boxes</Text> — every pathway gene that has an omics value in this dataset is
                coloured by its value on a <Text strong>5-segment ramp</Text> (default blue → light blue → purple →
                light orange → red, low → mid → high). This is a real per-dataset colouring, not just your hit genes —
                you see the whole pathway's activity landscape.</li>
              <li><Text strong>Grey boxes</Text> — the gene was <Text strong>not detected</Text> in this dataset (no
                omics value), not "zero expression".</li>
              <li><Text strong>Red-outlined boxes</Text> — your hit genes; toggleable with the
                <Text strong>Highlight hit</Text> checkbox at the map's top-left (on by default; the toggle repaints in
                place, no reload): <UiCheckbox checked /> <span style={{ fontSize: 12 }}>Highlight hit</span></li>
              <li><Text strong>Arrows</Text> — activation / inhibition / phosphorylation directions from the KEGG
                relation data; a coloured box with a red outline sitting at the end of an activation arrow is exactly
                the kind of "this hit drives that downstream gene" read you want to check.</li>
            </ul>
          </li>
          <li><Text strong>Legend</Text> (inside the SVG, two rows) — row 1: the 5-segment ramp + a grey "Undetected"
            swatch + a white-with-red-outline "hit" swatch; row 2: this dataset's actual
            <Text code>min / mid / max</Text> values printed under the ramp — the colour scale is <Text strong>relative
            to this dataset's range</Text>, so the same gene can be red in one dataset and blue in another.</li>
          <li><Text strong>Palette switching</Text> — changing the tab's colour scheme swaps the ramp hexes in the
            rendered SVGs in place (no server call, no flicker).</li>
          <li><Text strong>Export</Text> — each section has an <Text strong>SVG</Text> download button
            (<Text code>kegg-hsa05200.svg</Text> style). PNG is not offered — the map is vector-native.</li>
        </ul>
        <img src="/clinomicscope/examples/kegg-hsa05200.svg" alt="Pathview tab — TCGA-KIRC KEGG Pathways in cancer" loading="lazy" style={{ width: '100%', maxWidth: 820, border: '1px solid #e2e6ed', borderRadius: 8, margin: '4px 0 4px' }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The Pathview tab, TCGA-KIRC 9-gene signature: KEGG "Pathways in cancer" — every pathway gene coloured by its expression (5-step ramp, relative to this dataset's min/mid/max), hit genes red-outlined (toggle via "Highlight hit"), grey = not detected.</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> Loading: "Mapping genes onto KEGG pathways…" (the server renders the
          maps, up to ~30 s — be patient). Empty: "No KEGG pathway with ≥5 of your analysed genes — add more genes or
          try a different gene set". Error: "Failed to load KEGG pathways…" with a retry suggestion. The colour ramp's
          min/mid/max only makes sense within one dataset — don't compare colours across two different runs.
        </Paragraph>
        <Title level={5} id="an-pathview-calibration" style={{ scrollMarginTop: 80 }}>Coordinate accuracy</Title>
        <Paragraph style={{ fontSize: 13 }}>
          Each gene box is placed exactly on the official KEGG pathway image: the server parses the pathway's official
          KGML geometry and applies a per-pathway calibration against the canonical PNG, so a box lands on its gene's
          true position — the colour you read for a gene is anchored to the correct box, not an approximation. If you
          want to reproduce this yourself, the standard tools are the <Text code>pathview</Text> R package or the
          KEGG Mapper web service, which place genes on the same official maps.
        </Paragraph>
                </>
              ),
            },
          ]}
        />
      </div>

      {/* Group 5 — Single-cell & spatial */}
      <div id="an-res-sc" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-res-sc') ? ['an-res-sc'] : []}
          onChange={(keys) => toggleGroup('an-res-sc', keys)}
          items={[
            {
              key: 'an-res-sc',
              label: groupLabel('an-res-sc', 'Results · Single-Cell & Spatial'),
              children: (
                <>
                  <Paragraph style={{ fontSize: 13 }}>
                    From patient cohorts down to cellular and spatial resolution — available for Integrative Hub single-cell
                    (<a href="#an-tab-scrna" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-scrna'); }}>scRNA</a>) and
                    spatial (<a href="#an-tab-spatial" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-spatial'); }}>Spatial</a>)
                    datasets. Other datasets show an explanation page instead of these tabs.
                  </Paragraph>
                  <div style={{ marginBottom: 8 }}>
                    <TabChip id="an-tab-scrna" label="scRNA" />
                    <TabChip id="an-tab-spatial" label="Spatial" />
                  </div>
                  <Title level={5} id="an-tab-scrna" style={{ scrollMarginTop: 80 }}>scRNA: single-cell composition</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text> The scRNA tab (Integrative Hub single-cell
          datasets such as <Text code>ccRCC_scRNA_ICB</Text>) reads out cell-level transcriptomes aggregated into
          <Text strong>meta-cells</Text> (transcriptionally similar cells merged; dot size = cell count). Top to
          bottom:
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>1.1 Meta-cell UMAP overview</Text> — one dot per meta-cell, <Text strong>Colour by</Text>
            dropdown with four modes: <Text strong>Cell type</Text> (plus a top/sub-cell-type sub-dropdown),
            <Text strong>Gene expression</Text> (gene picker), <Text strong>Signature (module)</Text> (1–50 genes) and
            <Text strong>QC metric</Text> (UMI counts / genes detected / % mitochondrial / % ribosomal, aggregated per
            meta-cell). The <Text strong>link to right lineage</Text> switch highlights the selected lineage here.
            Hover: <Text code>title · subtype · n cells</Text>. Cells clustering together are transcriptionally
            similar — cluster position <Text strong>is</Text> identity.</li>
          <li><Text strong>1.2 Lineage UMAP</Text> — every cell of one lineage plotted individually. Two dropdowns:
            <Text strong>Lineage</Text> (each option shows cell / subtype counts) and <Text strong>Projection</Text>:
            <Text strong>Re-clustered UMAP</Text> (a fresh UMAP per lineage — resolves subtypes hidden in the overview)
            vs <Text strong>Full-dataset UMAP</Text> (the same coordinate system as 1.1 — positional comparison).
            Colour by cell type / gene / signature (QC is not offered here).</li>
          <li><Text strong>1.3 Gene expression by cell type</Text> — a violin per cell type for the gene you selected
            in 1.1/1.2: Gaussian-KDE density shape (half-width 20 px, filled), a <Text strong>median bar</Text>, the
            y axis on <Text code>log1p expr</Text>, and the <Text strong>% of expressing cells</Text> printed under
            each cell type's name on the x axis. Two rows: by major cell type, and by the selected lineage's subtypes
            (rotated labels) once a lineage is chosen.</li>
          <li><Text strong>2.1 Sample-level fraction vs clinical</Text> — per-sample scatter of one cell type's
            fraction against a clinical variable (both dropdowns), with Spearman ρ, the OLS fit line and the 95% CI
            drawn in-plot and ρ / p / n annotated (e.g. <Text code>ρ = 0.42 · p = 0.003 · n = 69</Text>).</li>
          <li><Text strong>2.2 Fraction by clinical group</Text> — the same cell type × clinical pair as box + jitter
            per group: the group medians and spread of the fraction.</li>
          <li><Text strong>3.1 Stacked composition</Text> — one stacked bar per sample (lineage level = 7 classes, or
            one lineage's subtypes via the Level dropdown), <Text strong>ordered by a clinical variable</Text>; the
            x-axis sample labels are coloured by clinical group, and the side panel pools the composition by group.
            Hovering a legend entry highlights that cell type in both charts.</li>
          <li><Text strong>3.2 Marker-gene × sample heatmap</Text> — each cell type's top marker genes (top-N
            dropdown: 4–15) across samples ordered by a clinical group (label colours = group). Markers are found by
            meta-cell-level enrichment: mean log1p of the type vs the rest of the dataset, requiring ≥ 10% of the
            type's meta-cells to express the gene. The vertical colour legend is draggable (filter |z| range).</li>
          <li><Text strong>Shared interactions</Text> — the UMAPs are zoom-lens charts (zoom / pan to ~6× with an
            overview minimap while zoomed, legend band below, SVG / PNG export keeping the current view and
            downsampling huge plots). Every panel exports via its top-right buttons
            (<Text code>umap-…</Text>, <Text code>scrna-composition-…</Text>, <Text code>stacked-composition</Text>,
            <Text code>marker-heatmap</Text>, <Text code>violin</Text>).</li>
        </ul>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '12px 20px', margin: '6px 0 10px', padding: '10px 12px', border: '1px dashed #c9d4e2', borderRadius: 8, background: '#f7fafd' }}>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>① UMAP header bar</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiSelect label="Colour by" value="Cell type" width={140} />
              <UiSelect label="Sub-type" value="all (top-level)" width={148} />
              <UiSwitch on />
              <span style={{ fontSize: 11.5, color: '#8c8fa3' }}>link to right lineage</span>
              <UiBtn>SVG</UiBtn>
              <UiBtn>PNG</UiBtn>
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>② Gene picker (Colour by = Gene expression / Signature)</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiTag color="#1a5276">VHL</UiTag>
              <UiTag color="#1a5276">CXCL13</UiTag>
              <UiTag color="#8c8fa3">+ add gene…</UiTag>
              <span style={{ fontSize: 11.5, color: '#8c8fa3' }}>(1–50 genes, comma-separated)</span>
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>③ 1.2 Lineage UMAP dropdowns</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiSelect label="Lineage" value="TNK (2,876 cells)" width={170} />
              <UiSelect label="Projection" value="Re-clustered UMAP" width={170} />
              <UiSelect label="Colour by" value="Cell type" width={140} />
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>④ 2.1 / 2.2 and 3.1 / 3.2 dropdowns</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiSelect label="Cell type" value="CD8 Tex (CXCL13+)" width={160} />
              <UiSelect label="Clinical" value="pre/post ICB" width={150} />
              <UiSelect label="Level" value="lineage (7)" width={140} />
              <UiSelect label="Top-N" value="8 markers" width={130} />
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>⑤ Legend band under every UMAP / composition chart</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px 0' }}>
              <UiLegendItem color="#E69F00" label="CD4 T" />
              <UiLegendItem color="#56B4E9" label="CD8 Tex" />
              <UiLegendItem color="#009E73" label="CD8 T" />
              <UiLegendItem color="#F0E442" label="NK" />
              <UiLegendItem color="#0072B2" label="Macrophage" />
              <UiLegendItem color="#D55E00" label="B" />
              <UiLegendItem color="#CC79A7" label="Endothelial" />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 6 }}>
              <UiRamp colors={['#f7fbff', '#9ecae1', '#08306b']} labels={['low', 'mid', 'high']} />
              <span style={{ fontSize: 11.5, color: '#8c8fa3' }}>continuous legend (drag its ends to filter |z| / expression range)</span>
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 16px', margin: '8px 0 4px' }}>
          <figure style={{ flex: '1 1 46%', maxWidth: 480, margin: 0 }}>
            <img src="/clinomicscope/examples/umap-cell-type.svg" alt="scRNA meta-cell UMAP coloured by cell type" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>1.1 Meta-cell UMAP overview</b> — one dot per meta-cell (dot size = cell count), coloured by cell type; the legend band below the plot lists the classes.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', maxWidth: 480, margin: 0 }}>
            <img src="/clinomicscope/examples/umap-vhl.svg" alt="scRNA meta-cell UMAP coloured by VHL expression" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>1.1 · Colour by = Gene expression (VHL)</b> — the same UMAP shaded by log1p UMI; the continuous legend on the right is draggable (filter the spots).</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', maxWidth: 480, margin: 0 }}>
            <img src="/clinomicscope/examples/umap-qc.svg" alt="scRNA meta-cell UMAP coloured by percent mitochondrial" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>1.1 · Colour by = QC metric (% mitochondrial)</b> — quality control directly on the UMAP; legend 0–18.88 %mt.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', maxWidth: 480, margin: 0 }}>
            <img src="/clinomicscope/examples/umap-tnk.svg" alt="scRNA lineage UMAP re-clustered for the TNK lineage" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>1.2 Lineage UMAP (TNK)</b> — every cell of one lineage re-clustered, resolving subtypes; the scrollable legend on the right lists them.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/examples/violin-vhl-major.svg" alt="scRNA VHL violins by major cell type" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>1.3 Gene expression by cell type (VHL)</b> — one violin per major cell type (median bar, % expressing cells under each label).</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/examples/violin-vhl-sub.svg" alt="scRNA VHL violins by lineage subtypes" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>1.3 · the selected lineage's subtypes</b> — the same gene across subtypes (rotated labels, legend on the right).</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/examples/scrna-comp.svg" alt="scRNA sample-level cell-type fraction vs clinical scatter" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>2.1 Sample-level fraction vs clinical</b> — CXCL13+ CD8 Tex fraction vs pre/post-ICB: Spearman ρ, OLS fit and 95% CI (legend: OLS fit / samples).</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/examples/scrna-compg-box.svg" alt="scRNA cell-type fraction by clinical group boxplot" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>2.2 Fraction by clinical group</b> — the same cell type × clinical pair as box + jitter: medians and spread per group.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/examples/stacked-lineage.svg" alt="scRNA stacked composition per sample by lineage" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>3.1 Stacked composition</b> — one stacked bar per sample (7 lineages), ordered by a clinical variable; the legend lists the lineages.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/examples/stacked-by-group.svg" alt="scRNA pooled composition by clinical group" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>3.1 · pooled by group</b> — the side panel: composition summed per clinical group (shared legend with the main chart).</figcaption>
          </figure>
          <figure style={{ flex: '1 1 100%', maxWidth: 820, margin: 0 }}>
            <img src="/clinomicscope/examples/marker-heatmap.svg" alt="scRNA marker-gene by sample heatmap" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>3.2 Marker-gene × sample heatmap</b> — each cell type's top marker genes across samples (ordered by clinical group); the vertical colour legend is draggable (filter |z|).</figcaption>
          </figure>
        </div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Reading it &amp; limits.</Text> Clinical variables are intentionally <Text strong>not</Text>
          offered as UMAP colours — the UMAPs' readout is purely transcriptional; clinical association lives in the
          2.x panels instead. The composition panels quantify, e.g., whether a cell type expands in post-ICB vs
          treatment-naive samples (ρ and the group boxes). For datasets without cell-level data the tab shows an
          explanation page.
        </Paragraph>
        <Title level={5} id="an-tab-spatial" style={{ scrollMarginTop: 80 }}>Spatial: slide-level spatial transcriptomics</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>What it answers.</Text> Where each cell type sits in the tissue, where tumour
          meets stroma, which cell types communicate across that interface, and whether a gene's expression is
          spatially clustered. This is the resolution at which tumour-microenvironment hypotheses actually live.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>When to use it.</Text> Only for datasets with slide-level spatial transcriptomics (Integrative
          Hub spatial cohorts such as <Text code>ccRCC_spatial</Text>; bulk and single-cell datasets show an
          explanation page instead). Use it to test tissue-scale hypotheses: is the immune infiltrate at the invasive
          edge? Is the hypoxic programme concentrated in tumour regions? Which ligand–receptor pairs connect the tumour
          to its surroundings?
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>How it works.</Text> You pick <Text strong>one slide at a time</Text> (Visium / CosMx / Slide-seq),
          and four square spot plots stay in sync: <Text strong>1.1 Cell Type</Text> (each spot coloured by its
          cell-type annotation — the major cell type, or the dominant deconvolution fraction where deconvolution
          exists; zooming past ~4× turns the dots into per-spot composition pies), <Text strong>1.2 Tumor / Stroma
          Interface</Text> (spots classified as tumour / normal / boundary from a per-spot tumour score — the
          deconvolution cancer-cell fraction (Malignant + SEM1 tumour cells), or a 0/1 call from the tumour cell-type
          annotation when a slide has no deconvolution — with an adjustable threshold, default 0.4; a normal spot
          adjacent to a tumour spot is called a boundary), <Text strong>1.3 Single Gene</Text> (log(1+UMI) of one gene,
          with a draggable colour-scale filter) and <Text strong>1.4 Signature</Text> (mean log(1+UMI) module score
          over 1–50 genes). Below the plots sit five statistics panels: <Text strong>2.1 TME cell-type fraction vs
          clinical</Text> (Spearman ρ + linear fit with 95% CI; cell types can be counted from three sources — the
          <Text strong>major</Text> annotation, the <Text strong>deconvolution</Text> fractions, or the fine-grained
          <Text strong>raw</Text> labels; tumour spots excluded, deconvolution TME fractions re-based to the non-tumour
          total), <Text strong>2.2 Per-slide co-localisation</Text> (two deconvolution fractions correlated across
          spots within each slide — one ρ per slide, box + jitter grouped by a clinical variable),
          <Text strong>3 Cell–Cell Communication (L–R)</Text> (ligand-receptor pairs from PairsLigRec / CellPhoneDB /
          CellChat scored by summing ligand × receptor co-expression over neighbouring spots in both directions,
          normalised per neighbour pair; optionally split by the sender spot's tissue class or shown as a sender ×
          receiver cell-type-pair heatmap), <Text strong>4 L–R by Clinical Group</Text> (slides split by a clinical
          variable, Mann-Whitney U; numeric variables split at the median) and <Text strong>5 Spatial Autocorrelation
          (Moran's I)</Text> — how strongly a gene's expression clusters across neighbouring spots (I &gt; 0
          clustered, ~0 random, &lt; 0 dispersed), P from 199 spatial shuffles.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>What data it needs.</Text> A spatial dataset with slide-level spot coordinates, cell-type
          annotation / deconvolution and (optionally) expression. Only Integrative Hub spatial cohorts qualify; every
          other dataset shows an explanation page. Panel 2.1 works best with a two-level clinical variable; 3–5 need at
          least one slide with enough spots (the example below has 1,659).
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text> The Spatial tab, top to bottom:
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Slide dropdown</Text> — top-left <UiSelect value="GSM7974884 (Visium)" width={170} />: pick
            <Text strong>one slide at a time</Text> (each option
            is a tissue section, e.g. <Text code>GSM7974884 (Visium)</Text>). The four plots below load together and
            stay in sync; switching slides reloads all of them. The current slide's technology (Visium / CosMx /
            Slide-seq) is shown in the option.</li>
          <li><Text strong>The four square spot plots</Text> — one dot per capture spot, drawn at its physical position
            on the tissue (axis-free, scaled to the canvas, square aspect ratio). Each card has a numbered title, a
            <Text strong>?</Text> HelpTip explaining its method (hover it — every panel's exact definition lives
            there), and an SVG / PNG export button in its top-right corner:
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>1.1 Cell Type</Text> — each spot coloured by its cell-type annotation. The small
                dropdown above the plot switches the annotation source: the <Text strong>major</Text> cell type
                (available for every slide) or the <Text strong>deconvolution</Text> fractions (a subset of slides,
                labelled). The <Text strong>legend band</Text> under the plot lists the classes with their colours.
                Zoom past ~4× and the dots turn into <Text strong>per-spot composition pies</Text> (the fractions of
                the deconvolution mixture at that spot).</li>
              <li><Text strong>1.2 Tumor / Stroma Interface</Text> — spots classified as tumour (red) / normal (blue) /
                boundary (amber) from a per-spot tumour score. The <Text strong>threshold dropdown</Text> (default
                0.4) sets the tumour-score cut-off; a normal spot adjacent to a tumour spot is called a boundary. This
                plot is your "where is the invasive edge" view — the boundary band is where tumour–stroma communication
                happens.</li>
              <li><Text strong>1.3 Single Gene</Text> — the <Text code>log(1+UMI)</Text> expression of one gene (gene
                dropdown above), coloured blue→red on a continuous scale. The <Text strong>draggable colour legend</Text>
                (visualMap) filters which spots are drawn — drag its ends to threshold (e.g. show only spots above a
                cut-off).</li>
              <li><Text strong>1.4 Signature</Text> — the mean <Text code>log(1+UMI)</Text> module score of 1–50
                selected genes (edit the gene list in the signature picker); same continuous colouring and filter as
                1.3.</li>
            </ul>
          </li>
          <li><Text strong>Zoom-lens interaction (all four plots)</Text> — scroll the wheel to zoom in place, drag to
            pan; the x and y axes zoom independently and the depth is capped at ~6×. Spot size grows with the zoom so
            spots keep their relative size. While zoomed, a small <Text strong>overview minimap</Text> in the top-left
            shows the whole slide with a draggable window. The exported SVG keeps exactly the current zoom window and
            colour filter, and downsamples very large slides (&gt; 20,000 spots) so the file stays small.</li>
          <li><Text strong>2.1 TME cell-type fraction vs clinical</Text> — for each slide, the fraction of one cell
            type plotted against a clinical variable (two dropdowns: cell type and clinical variable). Spearman ρ, the
            linear fit and the 95% CI quantify the trend. Tumour spots are excluded and deconvolution TME fractions are
            re-based to the non-tumour total so slides are comparable (the cell-type dropdown labels which source each
            option uses: major across all slides vs deconvolution subset).</li>
          <li><Text strong>2.2 Per-slide co-localisation</Text> — pick two cell types (two dropdowns) and a clinical
            grouping variable: within each slide the two fractions are correlated across spots (one Spearman ρ per
            slide), and the per-slide ρ values are shown as box + jitter grouped by the clinical variable — "do these
            two cell types occupy the same spots, and does that co-occurrence differ between groups?".</li>
          <li><Text strong>3 Cell–Cell Communication (L–R)</Text> — ligand–receptor pairs from public interaction
            databases (PairsLigRec, CellPhoneDB, CellChat), scored by summing ligand × receptor co-expression over
            neighbouring spots (both directions), normalised per neighbour pair. Two views via the toggle:
            <Text strong>By sender class</Text> (the score split by the sender spot's tissue class — tumour /
            boundary / normal; shows which compartment emits the signal) and <Text strong>Type-pair heatmap</Text>
            (sender × receiver cell-type pairs, row-normalised share). The gene-set picker sets which ligands you
            probe.</li>
          <li><Text strong>4 L–R by Clinical Group</Text> — the same per-neighbour-pair L–R score computed per slide,
            then slides split by a clinical variable and compared with a <Text strong>Mann-Whitney U</Text> test
            (numeric variables split at the median into High/Low) — "does this communication change between clinical
            groups?".</li>
          <li><Text strong>5 Spatial Autocorrelation (Moran's I)</Text> — one row per queried gene: how strongly its
            expression clusters across neighbouring spots (I &gt; 0 clustered, ~0 random, &lt; 0 dispersed), with the
            P value from 199 random spatial shuffles of the expression values. Edit the gene list to probe your
            candidates.</li>
        </ul>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>When a slide has no per-spot expression.</Text> A slide can sit in a dataset with its coordinates
          and cell-type composition loaded while its expression matrix was never imported (currently the 18 Visium
          slides of <Text code>headneck_HNSCC_spatial</Text>). Instead of painting an all-zero map — which would read as
          "nothing is expressed here" — plots 1.3, 1.4, 3 and 5 state
          <Text code>No per-spot expression data for this slide</Text>, and 1.3 distinguishes the other case
          (<Text code>No expression for &lt;gene&gt; on this slide</Text>) for a gene that is simply absent from a
          targeted panel. Composition plots (1.1, 1.2, 2.1, 2.2) keep working because they do not need expression.
          Cross-slide L–R comparisons (3.4) still include such slides as zero-scoring, so treat that panel with care on
          datasets that mix platforms.
        </Paragraph>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '12px 20px', margin: '6px 0 10px', padding: '10px 12px', border: '1px dashed #c9d4e2', borderRadius: 8, background: '#f7fafd' }}>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>① Slide dropdown — one slide at a time</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiSelect label="Slide" value="GSM7974884 (Visium)" width={200} />
              <span style={{ fontSize: 11.5, color: '#8c8fa3' }}>2 slides · deconvolution ✓</span>
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>② Each spot-plot card header (hover the “?” to read the method)</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ ...shadowChip, padding: '2px 10px', fontWeight: 600, color: '#1a5276' }}>1.1 Cell Type</span>
              <UiHelpTip />
              <UiBtn>SVG</UiBtn>
              <UiBtn>PNG</UiBtn>
              <UiSelect label="Annotation" value="major" width={120} />
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>③ 1.2 threshold dropdown · 1.3/1.4 gene &amp; signature pickers</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiSelect label="Threshold" value="0.4" width={110} />
              <UiSelect label="Gene" value="VEGFA" width={130} />
              <UiTag color="#e67e22">Hi</UiTag>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>
              <UiRamp colors={['#f7fbff', '#9ecae1', '#08306b']} labels={['low', 'mid', 'high']} />
              <span style={{ fontSize: 11.5, color: '#8c8fa3' }}>draggable colour legend — drag the handle down to hide low-expression spots</span>
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>④ 2.1 / 2.2 / 3 / 4 dropdowns &amp; toggles</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <UiSelect label="Cell type" value="CD8 T (deconv)" width={170} />
              <UiSelect label="Clinical" value="OS status" width={140} />
              <UiSelect label="L-R pairs" value="cellphoneDB+LigRec" width={160} />
              <UiSelect label="View" value="By sender class" width={140} />
              <UiCheckbox checked />
              <UiCheckbox />
            </div>
          </div>
          <div style={{ maxWidth: '100%' }}>
            <div style={{ fontSize: 11, color: '#8c8fa3', marginBottom: 5 }}>⑤ 1.1 legend band — one swatch per cell type</div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px 0' }}>
              <UiLegendItem color="#E69F00" label="Tumour I" />
              <UiLegendItem color="#56B4E9" label="Tumour II" />
              <UiLegendItem color="#009E73" label="Endothelial" />
              <UiLegendItem color="#F0E442" label="CAF" />
              <UiLegendItem color="#0072B2" label="Myeloid" />
              <UiLegendItem color="#D55E00" label="T-cell" />
              <UiLegendItem color="#CC79A7" label="Malignant" />
            </div>
          </div>
        </div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> For any dataset without slide-level spatial transcriptomics this tab
          shows an explanation page (not an error) — Spatial only exists for Integrative Hub spatial cohorts. A slide
          without deconvolution shows the interface plot in major-mode only (the threshold dropdown becomes inactive,
          and 2.2 needs two deconvolution types, so it may be unavailable for such slides).
        </Paragraph>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 16px', margin: '8px 0 4px' }}>
          <figure style={{ flex: '1 1 46%', maxWidth: 480, margin: 0 }}>
            <img src="/clinomicscope/docs/spatial-cell-type.svg" alt="Spatial cell-type spot plot of the ccRCC_spatial slide" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>1.1 Cell Type</b> — ccRCC_spatial slide GSM7974884 (Visium, 1,659 spots), each spot coloured by its dominant cell type; the legend band below the plot lists the classes.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', maxWidth: 480, margin: 0 }}>
            <img src="/clinomicscope/docs/spatial-interface.svg" alt="Spatial tumour/stroma interface spot plot" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>1.2 Tumor / Stroma Interface</b> — spots classified tumour (red) / boundary (amber) / normal (blue); the legend gives the three classes.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', maxWidth: 480, margin: 0 }}>
            <img src="/clinomicscope/docs/spatial-gene.svg" alt="Spatial single-gene VEGFA expression spot plot" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>1.3 Single Gene (VEGFA)</b> — log(1+UMI) per spot on a blue→red continuous scale; the draggable colour legend filters the spots.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', maxWidth: 480, margin: 0 }}>
            <img src="/clinomicscope/docs/spatial-signature.svg" alt="Spatial module signature score spot plot" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>1.4 Signature</b> — mean log(1+UMI) module score over the selected genes; same continuous colouring and filter as 1.3.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/docs/spatial-composition.svg" alt="Spatial TME cell-type fraction vs clinical scatter" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>2.1 TME cell-type fraction vs clinical</b> — fraction per slide plotted against a clinical variable with Spearman ρ and OLS fit (legend: OLS fit / slides).</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/docs/spatial-pairwise.svg" alt="Spatial per-slide co-localisation boxplot" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>2.2 Per-slide co-localisation</b> — one ρ per slide (two cell types correlated across spots), box + jitter grouped by a clinical variable (legend: box / slide ρ).</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/docs/spatial-lr.svg" alt="Spatial L-R communication score by sender class" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>3 Cell–Cell Communication (L–R) · By sender class</b> — L–R scores stacked by the sender spot's tissue class: Tumour / Boundary / Normal.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/docs/spatial-lr-heatmap.svg" alt="Spatial L-R type-pair heatmap" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>3 · Type-pair heatmap</b> — sender × receiver cell-type pairs as a heatmap; the legend shows the colour ramp (0 to ≥ 1).</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/docs/spatial-lr-clin.svg" alt="Spatial L-R score by clinical group comparison" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>4 L–R by Clinical Group</b> — the L–R score per slide split by clinical group (Mann-Whitney U); legend: naive / treated.</figcaption>
          </figure>
          <figure style={{ flex: '1 1 46%', minWidth: 320, margin: 0 }}>
            <img src="/clinomicscope/docs/spatial-moran.svg" alt="Spatial Moran's I autocorrelation chart" loading="lazy" style={{ width: '100%', border: '1px solid #e2e6ed', borderRadius: 8 }} />
            <figcaption style={{ fontSize: 12, color: '#8c8fa3', marginTop: 2 }}><b>5 Spatial Autocorrelation (Moran's I)</b> — I per gene with its P-value; red = p &lt; 0.05 (spatially clustered), grey = n.s. (legend states both).</figcaption>
          </figure>
        </div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Reading the results — worked example.</Text> On <Text code>ccRCC_spatial</Text> slide
          <Text code>GSM7974884</Text> (Visium, 1,659 spots), the <Text strong>Moran's I</Text> panel shows
          <Text strong>CA9</Text> — a classic HIF target in ccRCC — with I = <Text strong>0.144</Text>
          (P = 0.005, 199 shuffles): its expression is far from randomly scattered, it clusters in coherent spatial
          domains, consistent with hypoxic tumour regions. The <Text strong>L–R</Text> panel with VEGFA as the
          ligand ranks <Text strong>VEGFA → ITGB1</Text> first (raw score 382,872; normalised 80.8 per neighbour pair),
          and splitting by sender tissue class shows the signal comes overwhelmingly from <Text strong>Tumour</Text>
          spots (356,530 vs 23,820 boundary vs 2,522 normal) — tumour cells secreting VEGFA into the surrounding
          stroma, a spatially explicit version of the classic angiogenic story. Read the interface plot (1.2) together
          with these numbers: the boundary band is where such communication physically happens.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>In your own research.</Text> Use 1.1–1.4 to describe the tissue architecture of your cohort,
          2.1/2.2 to tie cell-type abundance and co-occurrence to clinical variables (e.g. does the myeloid fraction
          track with grade?), 3–4 to nominate ligand–receptor pairs for functional follow-up (blockade / knockdown),
          and 5 to decide whether a gene's pattern is spatial at all before investing in spatial validation. Export
          figures with the zoom window you want to show — the exported SVG keeps exactly what you see.
        </Paragraph>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Limits.</Text> Moran's I depends on the spot graph built from physical adjacency — slides with
          few spots or sparse tissue have less power. L–R scores are co-expression based (ligand × receptor in
          neighbouring spots), a statistical proxy for communication, not direct evidence of binding. Deconvolution
          coverage differs across slides (labelled in the dropdowns), so compare panels only where the source is
          available.
                </Paragraph>
                </>
              ),
            },
          ]}
        />
      </div>

      {/* Group 6 — Structure & flow */}
      <div id="an-res-struct" style={{ scrollMarginTop: 80 }}>
        <Collapse
          ghost
          className="docs-result-group"
          expandIconPosition="start"
          activeKey={openGroups.includes('an-res-struct') ? ['an-res-struct'] : []}
          onChange={(keys) => toggleGroup('an-res-struct', keys)}
          items={[
            {
              key: 'an-res-struct',
              label: groupLabel('an-res-struct', 'Results · Structure & Flow'),
              children: (
                <>
                  <Paragraph style={{ fontSize: 13 }}>
                    Two global views of the whole cohort: transcriptome structure in 3D
                    (<a href="#an-tab-embedding" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-embedding'); }}>3D Embedding</a>)
                    and patient flow across clinical categories
                    (<a href="#an-tab-sankey" onClick={(e) => { e.preventDefault(); scrollToId('an-tab-sankey'); }}>Sankey</a>).
                  </Paragraph>
                  <div style={{ marginBottom: 8 }}>
                    <TabChip id="an-tab-embedding" label="3D Embedding" />
                    <TabChip id="an-tab-sankey" label="Sankey" />
                  </div>
                  <Title level={5} id="an-tab-embedding" style={{ scrollMarginTop: 80 }}>3D Embedding: PCA / UMAP sample space</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text>
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>Method radio</Text> — <Text strong>PCA</Text> (linear; the three axes are the top principal
            components and each axis label shows its explained variance, e.g. <Text code>PC1 (18.3%)</Text>) vs
            <Text strong>UMAP</Text> (nonlinear, usually resolves finer subgroups; computed on a 50-PC pre-reduction).
            Switching methods recomputes the embedding.</li>
          <li><Text strong>Colour by clinical feature</Text> — the dropdown (from your Step-3 variables); samples
            without a value for it fall into a grey <Text code>not annotated</Text> group.</li>
          <li><Text strong>The 3D scatter</Text> — one dot per expression sample, <Text strong>no subsampling</Text>
            (every profiled sample is shown; the title states <Text code>N samples × top M variable genes</Text> —
            the top ~2,000 by variance, z-scored, missing values imputed with the gene mean). Interaction hint below
            the controls: <Text code>Drag to rotate · scroll to zoom · right-drag to pan</Text>; hover a dot for the
            sample id and its clinical value.</li>
          <li><Text strong>Legend</Text> — right side: one swatch per level with its patient count; beyond 24 levels
            the legend folds into a grey <Text code>Other</Text> entry (the points keep their colours).</li>
          <li><Text strong>Caching</Text> — each <Text code>(dataset, omics, method)</Text> embedding is computed once
            and cached server-side: switching colour, palette or camera never recomputes (the note under the controls
            says so).</li>
          <li><Text strong>Export</Text> — PNG only (WebGL canvas), via the top-right button
            (<Text code>analysis-3d-pca.png</Text> / <Text code>analysis-3d-umap.png</Text>); the camera angle you
            export is the one you see.</li>
        </ul>
        <img src="/clinomicscope/examples/analysis-3d-pca.png" alt="3D Embedding tab — TCGA-KIRC PCA" loading="lazy" style={{ width: '100%', maxWidth: 820, border: '1px solid #e2e6ed', borderRadius: 8, margin: '4px 0 4px' }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The 3D Embedding tab, TCGA-KIRC (PCA): every expression sample in 3D — axis labels show each PC's explained variance; colour by a clinical feature to ask whether transcriptional groups match biology (PNG export only, WebGL).</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Reading it &amp; states.</Text> Cluster together = transcriptionally similar; colouring by a
          clinical feature shows whether transcriptional groups correspond to biology — clean separation means the
          feature stratifies the cohort, heavy overlap means it is transcriptionally weak. UMAP layouts carry random
          seed variation (run twice, minor differences — read clusters, not exact positions). Expression layer only:
          other omics show "3D embedding needs a continuous omics layer (e.g. expression)". While computing you see
          "Computing PCA…" / "Computing UMAP…".
        </Paragraph>
        <Title level={5} id="an-tab-sankey" style={{ scrollMarginTop: 80 }}>Sankey — patient flow</Title>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>Interface walkthrough — every element.</Text>
        </Paragraph>
        <ul style={{ fontSize: 13, lineHeight: 1.9, marginTop: 0 }}>
          <li><Text strong>The diagram</Text> — a patient-flow Sankey across the <Text strong>first four
            categorical clinical variables</Text> you selected in Step 3 (in your selection order; see below for the
            exact inclusion rules):
            <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>
              <li><Text strong>Node</Text> — one clinical level of one variable, labelled
                <Text code>Grade: G4</Text>, <Text code>Stage: Stage IV</Text>… Nodes of the same variable share one
                colour (each variable layer gets its own palette colour).</li>
              <li><Text strong>Link</Text> — a ribbon from a level of variable N to a level of variable N+1, width ∝ the
                number of patients carrying that combination. Hover a link: <Text code>Grade: G4 → Stage: Stage IV · N =
                42</Text>.</li>
              <li><Text strong>Reading it</Text> — thick parallel ribbons = dominant clinical trajectories; a node with
                a fat inflow but thin outflow means patients spread out; an absent link = a combination that does not
                exist in the cohort (and why — biological constraint or small sample). The chart answers "which
                clinical combinations actually occur, and how common are they?".</li>
              <li><Text strong>Levels with fewer than 20 patients</Text> are filtered out (they would add noise); the
                node count therefore reflects the cohort's real structure.</li>
              <li><Text strong>Which variables are included</Text> — only the <Text strong>first 4</Text> variables
                in your selection order are even considered (selecting 10 does not mean 10 layers), and each of those
                is kept only if it is categorical, has <Text strong>≥ 20 patients</Text> with non-NA values and
                collapses to <Text strong>2–12 distinct groups</Text>; survival endpoints, treatment variables,
                continuous numeric variables and variables already used as signature / pathway features are skipped.
                The tab's explanation panel lists exactly which variables were plotted and the reason every skipped
                one was excluded.</li>
            </ul>
          </li>
          <li><Text strong>Wide canvas + horizontal scrollbar</Text> — the canvas auto-widens so the right-hand labels
            are never cut off; scroll horizontally if the diagram is wider than the tab.</li>
          <li><Text strong>Export</Text> — SVG / PNG (<Text code>analysis-sankey</Text>).</li>
        </ul>
        <img src="/clinomicscope/examples/analysis-sankey.svg" alt="Sankey tab — TCGA-KIRC patient flow" loading="lazy" style={{ width: '100%', maxWidth: 820, border: '1px solid #e2e6ed', borderRadius: 8, margin: '4px 0 4px' }} />
        <div style={{ fontSize: 12, color: '#8c8fa3', marginBottom: 6 }}>The Sankey tab, TCGA-KIRC: patient flow across the first four categorical clinical variables (≥ 20 patients per level); ribbon width ∝ patient count.</div>
        <Paragraph style={{ fontSize: 13 }}>
          <Text strong>States you may hit.</Text> Needs at least <Text strong>2 categorical clinical variables</Text>
          with ≥ 20 patients per level ("Sankey requires ≥2 categorical clinical variables"). Only the first 4
          categorical variables are used — if you selected more, the rest don't appear, and the "Which variables are
          plotted" note in the tab's explanation names every included variable and explains each skip.
                </Paragraph>
                </>
              ),
            },
          ]}
        />
      </div>
    </div>

    <Divider />

    {/* ── Limits ── */}
    <div id="an-limits" style={{ scrollMarginTop: 80 }}>
      <Title level={4}>Limits &amp; Notes</Title>
      <ul>
        <li>≤ <Text strong>50 genes</Text>, ≤ <Text strong>10 clinical variables</Text>, ≤ <Text strong>500</Text> gene × variable combinations per job; gene symbols are validated against a safe character set.</li>
        <li>Results are kept <Text strong>2 hours</Text> and are lost on server restart (in-memory job registry); at most 4 jobs run concurrently, up to 100 wait in queue (429 beyond).</li>
        <li>Signature scores and MSigDB pathways exist only on the <Text strong>GDC hub</Text>; GEO/TIDE/ICI cohorts offer expression + clinical only.</li>
        <li>Small groups are skipped automatically: Fisher needs n ≥ 4, survival ≥ 10 patients with an event, Kruskal-Wallis ≥ 5 per group, heatmap/profile ≥ 3 per group.</li>
        <li>Gene sets with <Text strong>fewer than ~10 valid measurements</Text> are skipped per variable; heatmap requires ≥ 2 genes, profile ≥ 2 genes and ≥ 2 groups.</li>
        <li>Survival analysis runs automatically for every endpoint the dataset provides (OS / DSS / PFI).</li>
        <li>The <Text strong>Multivariate Cox (adjusted)</Text> panel (Forest tab) fits one model per gene with the selected clinical variables as covariates — it needs ≥ 1 usable covariate (a variable with variation across patients); <Text strong>mutation co-occurrence / exclusivity</Text> (Association tab, MUT layer) requires ≥ 2 genes.</li>
      </ul>
    </div>

    <Divider />
    <Paragraph type="secondary" style={{ fontSize: 12 }}>
      Prefer reading offline? The same content is available as a printable PDF with annotated screenshots.
    </Paragraph>
    <PdfButton />
  </DocLayout>
  );
};

export default DocsAnalysis;
